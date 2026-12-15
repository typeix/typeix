import {isArray, isDefined, isObject} from "@typeix/utils";
import {Injectable, Injector} from "@typeix/di";
import {IResolvedRoute, IRouteHandler, IRouteConfig, TRoute, URI, ICreatedRoute} from "./iroute";
import {ResolvedRoute, RouteRule, RouteConfig} from "./route-rule";
import {RouterError} from "./router-error";
import {IncomingMessage, ServerResponse} from "http";
import {Http2ServerResponse, Http2ServerRequest} from "http2";
import {Server} from "net";
import {URLSearchParams} from "url";
import {currentTelemetry, getRouteInfo, getTelemetry, TelemetrySpan} from "./telemetry";
import {
  GlobalMiddlewareContext,
  getRegisteredGlobalMiddleware,
  runGlobalMiddleware
} from "./internal/global-middleware";

/**
 * Proxy Protocol Headers
 */
const protoXFP = "x-forwarded-proto";
const protoMS = "x-forwarded-protocol";
/**
 * GROUP 1 ([scheme][authority][host][port])
 * GROUP 2 (scheme)
 * GROUP 3 (authority)
 * GROUP 4 (host)
 * GROUP 5 (port)
 * GROUP 6 (path)
 * GROUP 7 (?query)
 * GROUP 8 (query)
 * GROUP 9 (fragment)
 */
const URL_RE = /^(([^:\/\s]+):\/?\/?([^\/\s@]*@)?([^\/@:]*)?:?(\d+)?)?(\/[^?]*)?(\?([^#]*))?(#[\s\S]*)?$/;

/**
 * Leading path segments that contain only literal characters are safe to index verbatim.
 * Anything with a regex metacharacter or a route parameter stops the prefix and stays in the
 * always-checked candidate list of the node it stopped at.
 */
const LITERAL_SEGMENT = /^[A-Za-z0-9_-]+$/;

interface RouteCandidate {
  route: ICreatedRoute;
  /** position inside the per-method route list, used to merge candidates in registration order */
  order: number;
}

interface RouteIndexNode {
  children: Map<string, RouteIndexNode>;
  candidates: Array<RouteCandidate>;
}

function createIndexNode(): RouteIndexNode {
  return {children: new Map(), candidates: []};
}

/**
 * Split a path template or pathname into segments, dropping a leading and trailing empty segment.
 * Internal empty segments stay so a double slash cannot hide a prefix mismatch.
 * @param path
 */
function pathSegments(path: string): Array<string> {
  if (typeof path !== "string" || path.length === 0) {
    return [];
  }
  const parts = path.split("/");
  if (parts.length > 0 && parts[0] === "") {
    parts.shift();
  }
  if (parts.length > 0 && parts[parts.length - 1] === "") {
    parts.pop();
  }
  return parts;
}

/**
 * Whether a handler result is a native web `Response`.
 *
 * Read from `globalThis` so this package never needs the DOM lib types and a missing global
 * simply answers false.
 *
 * @param value what a handler returned
 * @since 9.8.0
 */
export function isWebResponse(value: any): boolean {
  const Constructor = (globalThis as any).Response;
  return typeof Constructor === "function" && value instanceof Constructor;
}

/**
 * Whether a handler result is a native web `ReadableStream`.
 * @param value what a handler returned
 * @since 9.8.0
 */
export function isWebReadableStream(value: any): boolean {
  const Constructor = (globalThis as any).ReadableStream;
  return typeof Constructor === "function" && value instanceof Constructor;
}

/**
 * Write a native web `Response` to a node response.
 *
 * Headers are copied once; repeated `set-cookie` values are preserved through `getSetCookie()`
 * when the runtime supports it. The body stream is pumped with backpressure and cancelled when the
 * client disconnects, so an aborted stream does not keep producing chunks.
 *
 * @param target node response
 * @param source web response
 * @since 9.8.0
 */
export async function writeWebResponse(target: any, source: any): Promise<void> {
  if (target.writableEnded) {
    await cancelWebStream(source.body);
    return;
  }
  target.statusCode = source.status;
  const setCookies = typeof source.headers?.getSetCookie === "function" ?
    source.headers.getSetCookie() :
    [];
  if (Array.isArray(setCookies) && setCookies.length > 0) {
    target.setHeader("set-cookie", setCookies);
  }
  source.headers?.forEach?.((value: string, key: string) => {
    if (key.toLowerCase() === "set-cookie") {
      return;
    }
    target.setHeader(key, value);
  });
  if (source.body === null || source.body === undefined) {
    if (!target.writableEnded) {
      target.end();
    }
    return;
  }
  await writeWebStream(target, source.body);
}

/**
 * Pump a web `ReadableStream` to a node response.
 *
 * @param target node response
 * @param stream web readable stream
 * @param contentType content type set when the response has none yet
 * @since 9.8.0
 */
export async function writeWebStream(target: any, stream: any, contentType?: string): Promise<void> {
  if (target.writableEnded) {
    await cancelWebStream(stream);
    return;
  }
  if (contentType !== undefined && typeof target.getHeader === "function" && !target.getHeader("content-type")) {
    target.setHeader("content-type", contentType);
  }
  const reader = stream.getReader();
  const cancel = (): void => {
    reader.cancel().catch(() => undefined);
  };
  target.once("close", cancel);
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done || target.writableEnded) {
        break;
      }
      const chunk = typeof value === "string" ? value : Buffer.from(value);
      if (!target.write(chunk)) {
        await drainOrClose(target);
      }
    }
    if (!target.writableEnded) {
      target.end();
    }
  } finally {
    target.removeListener("close", cancel);
    try {
      reader.releaseLock();
    } catch {
      /** the lock was already released while cancelling */
    }
  }
}

/**
 * Cancel a web stream body, ignoring a cancellation failure.
 * @param body the stream, when present
 */
async function cancelWebStream(body: any): Promise<void> {
  if (body !== null && body !== undefined && typeof body.cancel === "function") {
    await body.cancel().catch(() => undefined);
  }
}

/**
 * Run a telemetry operation, ignoring any failure it produces.
 * @param action the operation
 */
function safely(action: () => void): void {
  try {
    action();
  } catch {
    /** telemetry must never change request behaviour */
  }
}

/**
 * Resolve when the response can accept more data or has closed.
 * @param target node response
 */
function drainOrClose(target: any): Promise<void> {
  return new Promise(resolve => {
    if (target.writableEnded || target.destroyed) {
      resolve();
      return;
    }
    const done = (): void => {
      target.removeListener("drain", done);
      target.removeListener("close", done);
      resolve();
    };
    target.once("drain", done);
    target.once("close", done);
  });
}

/**
 * @since 1.0.0
 * @class
 * @name Router
 * @constructor
 * @description
 * Router is a component for handling routing in system.
 * All routes should be added during bootstrap process
 */

@Injectable()
export class Router {

  static readonly ERROR = "@typeix:TRACE";
  /**
   * @param {Array<Promise<ICreatedRoute>>} routes
   */
  private routes: Array<Promise<ICreatedRoute>> = [];
  /**
   * Await-once view of `routes`, rebuilt when the number of rules changes
   */
  private resolvedRoutes: Array<ICreatedRoute> | undefined;
  /**
   * Rules grouped by method, undefined when a rule has no method and the router must scan all
   */
  private methodIndex: Map<string, Array<ICreatedRoute>> | undefined;
  /**
   * Segment-prefix candidate index per method, built together with `methodIndex`
   */
  private routeIndexes: Map<string, RouteIndexNode> | undefined;

  /**
   * Helper to parse request.url
   * @param path
   * @param headers
   * @param defaultHost
   */
  static parseURI(path: string, headers: { [key: string]: any }, defaultHost = "localhost"): URI {
    const currentHost = Reflect.get(headers, "host") ?? defaultHost;
    let currentProtocol = "http";
    if (Reflect.has(headers, protoXFP)) {
      currentProtocol = Reflect.get(headers, protoXFP);
    } else if (Reflect.has(headers, protoMS)) {
      currentProtocol = Reflect.get(headers, protoMS);
    }
    const href = `${currentProtocol}://${currentHost}${path}`;
    const matches = URL_RE.exec(href);
    if (isArray(matches)) {
      const hash = matches[9];
      const searchParams = matches[8];
      const search = matches[7];
      const pathname = matches[6];
      const port = matches[5];
      const host = matches[4];
      const authority = matches[3];
      const protocol = matches[2];
      const origin = matches[1];
      return {
        pathname,
        hash,
        searchParams: new URLSearchParams(searchParams),
        search,
        protocol,
        href,
        port,
        host,
        origin,
        authority
      };
    }
    return {
      pathname: path
    };
  }

  /**
   * @since 1.0.0
   * @function
   * @name Router#addRules
   * @param {Array<IRouteConfig>} rules
   *
   * @description
   * Add route to routes list.
   * All routes must be inherited from Route interface.
   */
  addRules(rules: Array<IRouteConfig>): void {
    for (const config of rules) {
      this.addRule(RouteRule, config);
    }
  }

  /**
   * @since 1.0.0
   * @function
   * @name Router#addRule
   * @param {Function} Class
   * @param {IRouteConfig} config
   *
   * @description
   * Create rule and add rule to list
   */
  addRule(Class: TRoute, config?: IRouteConfig): void {
    this.routes.push(this.createRule(Class, config));
    this.resolvedRoutes = undefined;
  }

  /**
   * @since 1.0.0
   * @function
   * @name Router#parseRequest
   * @param {Injector} injector
   * @param {string} path
   * @param {String} method
   * @param {[key: string]: any} headers
   *
   * @description
   * Parse request based on pathName and method
   */
  async parseRequest(
    injector: Injector,
    path: string,
    method: string,
    headers: { [key: string]: any }
  ): Promise<IResolvedRoute> {
    const uri = Router.parseURI(path, headers);
    /**
     * Resolved once instead of per request: `this.routes` holds promises, and awaiting the
     * same settled promise for every rule made the walk cost an async hop per rule on top of
     * the rule's own promise.
     */
    await this.getResolvedRoutes();
    /**
     * A rule can only match its own method, so the walk is limited to that method. Falls back
     * to the full list when a custom rule was added without a config and therefore has no
     * method, which keeps "first rule wins" exact.
     */
    const routes = this.methodIndex === undefined ?
      (this.resolvedRoutes ?? []) :
      this.candidatesFor(method, uri.pathname);
    for (const route of routes) {
      /** rules are async by contract, a custom rule may resolve its route dynamically */
      const result = await route.rule.parseRequest(uri, method, headers);
      if (isObject(result)) {
        if (!injector.getParent()) {
          injector.setParent(route.injector);
        }
        if (result.rule === undefined && Object.isExtensible(result)) {
          result.rule = route.rule;
        }
        return result;
      }
    }
    throw new RouterError(
      `Router.parseRequest: ${path} no route found, method: ${method}`,
      404,
      {
        path,
        method
      }
    );
  }

  /**
   * Pipe server
   * @param {Server} server
   */
  pipe(server: Server): Server {
    server.on("request", async (
      request: IncomingMessage | Http2ServerRequest,
      response: ServerResponse | Http2ServerResponse
    ) => {
      let injector = new Injector();
      response.on("finish", () => injector.destroy());
      injector.set(request.constructor, request);
      injector.set(response.constructor, response);
      /**
       * Internal global middleware chain: no application code can register here, only typeix core
       * packages through `@typeix/router/internal`. The chain wraps routing so a global middleware
       * also covers unmatched routes and preflights.
       */
      const context: GlobalMiddlewareContext = {request, response, injector};
      try {
        await runGlobalMiddleware(getRegisteredGlobalMiddleware(this), context, async () => {
          await this.handleRequest(request, response, injector, undefined, context);
        });
      } catch (middlewareError) {
        if (!response.writableEnded) {
          const status = middlewareError instanceof RouterError ? middlewareError.getCode() : 500;
          const message = middlewareError instanceof RouterError ?
            middlewareError.getMessage() :
            (middlewareError instanceof Error ? middlewareError.message : String(middlewareError));
          response.statusCode = status;
          response.end(JSON.stringify({message, statusCode: status}));
        }
      }
    });
    return server;
  }

  /**
   * Http Servers request handlers
   * @param request
   * @param response
   * @param injector
   * @param error
   */
  async requestHandler(
    request: IncomingMessage | Http2ServerRequest,
    response: ServerResponse | Http2ServerResponse,
    injector: Injector,
    error?: RouterError
  ): Promise<any> {
    return await this.handleRequest(request, response, injector, error);
  }

  /**
   * Get route
   * @param path
   * @param handler
   * @param injector
   */
  get(path: string, handler: IRouteHandler, injector?: Injector): this {
    this.addRule(RouteRule, {
      path,
      handler,
      injector,
      method: "GET"
    });
    return this;
  }

  /**
   * Head route
   * @param path
   * @param handler
   * @param injector
   */
  head(path: string, handler: IRouteHandler, injector?: Injector): this {
    this.addRule(RouteRule, {
      path,
      handler,
      injector,
      method: "HEAD"
    });
    return this;
  }

  /**
   * Post route
   * @param path
   * @param handler
   * @param injector
   */
  post(path: string, handler: IRouteHandler, injector?: Injector): this {
    this.addRule(RouteRule, {
      path,
      handler,
      injector,
      method: "POST"
    });
    return this;
  }

  /**
   * Put route
   * @param path
   * @param handler
   * @param injector
   */
  put(path: string, handler: IRouteHandler, injector?: Injector): this {
    this.addRule(RouteRule, {
      path,
      handler,
      injector,
      method: "PUT"
    });
    return this;
  }

  /**
   * Delete route
   * @param path
   * @param handler
   * @param injector
   */
  delete(path: string, handler: IRouteHandler, injector?: Injector): this {
    this.addRule(RouteRule, {
      path,
      handler,
      injector,
      method: "DELETE"
    });
    return this;
  }

  /**
   * Connect route
   * @param path
   * @param handler
   * @param injector
   */
  connect(path: string, handler: IRouteHandler, injector?: Injector): this {
    this.addRule(RouteRule, {
      path,
      handler,
      injector,
      method: "CONNECT"
    });
    return this;
  }

  /**
   * Options route
   * @param path
   * @param handler
   * @param injector
   */
  options(path: string, handler: IRouteHandler, injector?: Injector): this {
    this.addRule(RouteRule, {
      path,
      handler,
      injector,
      method: "OPTIONS"
    });
    return this;
  }


  /**
   * Trace route
   * @param path
   * @param handler
   * @param injector
   */
  trace(path: string, handler: IRouteHandler, injector?: Injector): this {
    this.addRule(RouteRule, {
      path,
      handler,
      injector,
      method: "TRACE"
    });
    return this;
  }


  /**
   * Patch route
   * @param path
   * @param handler
   * @param injector
   */
  patch(path: string, handler: IRouteHandler, injector?: Injector): this {
    this.addRule(RouteRule, {
      path,
      handler,
      injector,
      method: "PATCH"
    });
    return this;
  }

  /**
   * OnError route
   * @param path
   * @param handler
   * @param injector
   */
  onError(path: string, handler: IRouteHandler, injector?: Injector): this {
    this.addRule(RouteRule, {
      path,
      handler,
      injector,
      method: Router.ERROR
    });
    return this;
  }

  /**
   * Request handling with the optional internal global middleware context.
   *
   * The public `requestHandler` keeps its signature; `pipe` passes the context so global
   * middleware can read the matched route and any handler error after the terminal operation.
   */
  private async handleRequest(
    request: IncomingMessage | Http2ServerRequest,
    response: ServerResponse | Http2ServerResponse,
    injector: Injector,
    error?: RouterError,
    context?: GlobalMiddlewareContext
  ): Promise<any> {
    try {
      let route: IResolvedRoute = await this.parseRequest(
        injector,
        request.url ?? "/",
        !!error ? Router.ERROR : (request.method ?? ""),
        request.headers
      );
      if (!injector.has(ResolvedRoute)) {
        injector.set(ResolvedRoute, route);
      }
      if (context !== undefined) {
        context.route = route;
      }
      /**
       * With telemetry global middleware active the server span already exists in the async
       * context; the request-level fallback only serves direct `requestHandler` calls.
       */
      const span = currentTelemetry() === undefined ? this.startRequestSpan(injector, route, request) : undefined;
      try {
        let result = await route.handler(injector, route);
        if (isWebResponse(result)) {
          await writeWebResponse(response, result);
        } else if (isWebReadableStream(result)) {
          await writeWebStream(response, result, "application/octet-stream");
        } else if (!response.writableEnded && Buffer.isBuffer(result)) {
          response.end(result);
        } else if (!response.writableEnded && isDefined(result)) {
          response.end(isObject(result) ? JSON.stringify(result) : result);
        } else if (!response.writableEnded) {
          response.end();
        }
        if (span !== undefined) {
          safely(() => {
            const info = (route as any).__typeixRouteInfo ?? getRouteInfo(injector);
            if (info !== undefined) {
              span.setAttribute("typeix.controller", info.controller);
              span.setAttribute("typeix.handler", info.handler);
            }
            span.setAttribute("http.response.status_code", response.statusCode);
            span.setStatus({code: response.statusCode >= 500 ? "error" : "ok"});
          });
        }
        return result;
      } catch (handlerError) {
        if (context !== undefined && context.error === undefined) {
          context.error = handlerError;
        }
        if (span !== undefined) {
          safely(() => {
            span.recordException(handlerError);
            span.setStatus({
              code: "error",
              message: handlerError instanceof Error ? handlerError.message : String(handlerError)
            });
          });
        }
        throw handlerError;
      } finally {
        if (span !== undefined) {
          safely(() => span.end());
        }
      }
    } catch (e) {
      const isRouterError = e instanceof RouterError;
      /**
       * While handling an error, a failed lookup of the `@OnError` route throws its own 404. That
       * lookup failure must not replace the original error's status: an unhandled exception is a
       * 500, not a missing route.
       */
      const isErrorRouteLookupFailure = isRouterError && error !== undefined &&
        String(e.getMessage()).startsWith("Router.parseRequest:");
      if (context !== undefined && context.error === undefined &&
        !(isRouterError && e.getCode() === 404)) {
        context.error = e;
      }
      if (isRouterError && !isErrorRouteLookupFailure) {
        response.statusCode = e.getCode();
      }
      if (!error) {
        if (!injector.has(RouterError)) {
          injector.set(RouterError, e);
        }
        return await this.handleRequest(request, response, injector, RouterError.from(e, 500), context);
      }
      if (isErrorRouteLookupFailure) {
        response.statusCode = error.getCode();
      }
      let result = JSON.stringify({
        message: error.getMessage(),
        stack: (error.stack ?? "").split("\n"),
        request: {
          method: request.method,
          url: request.url,
          headers: request.headers
        },
        statusCode: response.statusCode
      });
      if (!response.writableEnded) {
        response.end(result);
      }
      return result;
    }
  }


  /**
   * Start the request span when a telemetry provider is published.
   *
   * Telemetry failures are swallowed: a broken exporter or tracer must never change the response
   * or the exception a handler produced.
   */
  private startRequestSpan(
    injector: Injector,
    route: IResolvedRoute,
    request: IncomingMessage | Http2ServerRequest
  ): TelemetrySpan | undefined {
    const telemetry = getTelemetry(injector);
    if (telemetry === undefined) {
      return undefined;
    }
    let span: TelemetrySpan | undefined;
    safely(() => {
      const info = getRouteInfo(injector);
      const name = `HTTP ${route.method ?? request.method} ${route.path ?? route.url?.pathname ?? ""}`.trim();
      span = telemetry.startSpan(name, {
        kind: "server",
        attributes: {
          "http.request.method": route.method ?? request.method,
          "http.route": route.path,
          "url.path": route.url?.pathname,
          "typeix.controller": info?.controller,
          "typeix.handler": info?.handler
        }
        /** controller/handler are also set after the handler publishes ROUTE_INFO */
      });
    });
    return span;
  }

  /**
   * Created routes with the promises already awaited, invalidated whenever a rule is added.
   *
   * Also rebuilds the per method index. `methodIndex` stays undefined when any rule has no
   * method, which makes `parseRequest` scan the full list instead of risking a skipped rule.
   */
  private async getResolvedRoutes(): Promise<Array<ICreatedRoute>> {
    if (this.resolvedRoutes === undefined || this.resolvedRoutes.length !== this.routes.length) {
      this.resolvedRoutes = await Promise.all(this.routes);
      this.methodIndex = this.buildMethodIndex(this.resolvedRoutes);
      this.routeIndexes = this.methodIndex === undefined ? undefined : this.buildRouteIndexes(this.methodIndex);
    }
    return this.resolvedRoutes;
  }

  /**
   * Build the segment-prefix candidate index for each method.
   *
   * The trie only narrows the candidates; `RouteRule` still decides a match, and candidates are
   * merged back in registration order, so first-match-wins is unchanged. Only plain `RouteRule`
   * entries with a literal-safe leading path are attached deeper; anything else stays in the
   * always-checked list of the node where its safe prefix ends.
   * @param methodIndex
   */
  private buildRouteIndexes(methodIndex: Map<string, Array<ICreatedRoute>>): Map<string, RouteIndexNode> {
    const indexes = new Map<string, RouteIndexNode>();
    for (const [method, routes] of methodIndex) {
      const root = createIndexNode();
      routes.forEach((route, order) => {
        const template = route.path;
        if (route.rule.constructor !== RouteRule || typeof template !== "string") {
          root.candidates.push({route, order});
          return;
        }
        let node = root;
        for (const segment of pathSegments(template)) {
          if (!LITERAL_SEGMENT.test(segment)) {
            break;
          }
          let child = node.children.get(segment);
          if (child === undefined) {
            child = createIndexNode();
            node.children.set(segment, child);
          }
          node = child;
        }
        node.candidates.push({route, order});
      });
      indexes.set(method, root);
    }
    return indexes;
  }

  /**
   * Routes that can match a pathname, in registration order.
   * @param method
   * @param pathname
   */
  private candidatesFor(method: string, pathname: string): Array<ICreatedRoute> {
    const root = this.routeIndexes?.get(method);
    if (root === undefined) {
      return [];
    }
    const buckets: Array<Array<RouteCandidate>> = [];
    if (root.candidates.length > 0) {
      buckets.push(root.candidates);
    }
    let node = root;
    for (const segment of pathSegments(pathname)) {
      const child = node.children.get(segment);
      if (child === undefined) {
        break;
      }
      node = child;
      if (node.candidates.length > 0) {
        buckets.push(node.candidates);
      }
    }
    if (buckets.length === 0) {
      return [];
    }
    if (buckets.length === 1) {
      return buckets[0].map(candidate => candidate.route);
    }
    const merged: Array<RouteCandidate> = [];
    for (const bucket of buckets) {
      merged.push(...bucket);
    }
    merged.sort((left, right) => left.order - right.order);
    return merged.map(candidate => candidate.route);
  }

  /**
   * Group rules by method, keeping the original order inside each group
   * @param routes
   */
  private buildMethodIndex(routes: Array<ICreatedRoute>): Map<string, Array<ICreatedRoute>> | undefined {
    if (routes.some(route => !isDefined(route.method))) {
      return undefined;
    }
    const index = new Map<string, Array<ICreatedRoute>>();
    for (const route of routes) {
      const method = route.method as string;
      const group = index.get(method);
      if (group === undefined) {
        index.set(method, [route]);
      } else {
        group.push(route);
      }
    }
    return index;
  }

  /**
   * @since 1.0.0
   * @function
   * @name Router#createRule
   * @param {Function} Class
   * @param {IRouteConfig} config
   *
   * @description
   * Initialize rule
   */
  private async createRule(Class: TRoute, config?: IRouteConfig): Promise<ICreatedRoute> {
    const injector = await Injector.createAndResolveChild(
      config?.injector ?? new Injector(),
      Class,
      isDefined(config) ? [{provide: RouteConfig, useValue: config}] : []
    );
    return {
      injector,
      rule: injector.get(Class),
      /** used to build the per method index, undefined for a config-less custom rule */
      method: config?.method,
      /** template used to index a plain RouteRule by its literal leading segments */
      path: config?.path
    };
  }
}
