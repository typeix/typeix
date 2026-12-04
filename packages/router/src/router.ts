import {isArray, isDefined, isObject} from "@typeix/utils";
import {Injectable, Injector} from "@typeix/di";
import {IResolvedRoute, IRouteHandler, IRouteConfig, TRoute, URI, ICreatedRoute} from "./iroute";
import {ResolvedRoute, RouteRule, RouteConfig} from "./route-rule";
import {RouterError} from "./router-error";
import {IncomingMessage, ServerResponse} from "http";
import {Http2ServerResponse, Http2ServerRequest} from "http2";
import {Server} from "net";
import {URLSearchParams} from "url";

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
      this.resolvedRoutes :
      (this.methodIndex.get(method) ?? []);
    for (const route of routes) {
      /** rules are async by contract, a custom rule may resolve its route dynamically */
      const result = await route.rule.parseRequest(uri, method, headers);
      if (isObject(result)) {
        if (!injector.getParent()) {
          injector.setParent(route.injector);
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
      await this.requestHandler(request, response, injector);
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
    try {
      let route: IResolvedRoute = await this.parseRequest(injector, request.url, !!error ? Router.ERROR : request.method, request.headers);
      if (!injector.has(ResolvedRoute)) {
        injector.set(ResolvedRoute, route);
      }
      let result = await route.handler(injector, route);
      if (!response.writableEnded && Buffer.isBuffer(result)) {
        response.end(result);
      } else if (!response.writableEnded && isDefined(result)) {
        response.end(isObject(result) ? JSON.stringify(result) : result);
      } else if (!response.writableEnded) {
        response.end();
      }
      return result;
    } catch (e) {
      if (e instanceof RouterError) {
        response.statusCode = e.getCode();
      }
      if (!error) {
        if (!injector.has(RouterError)) {
          injector.set(RouterError, e);
        }
        return await this.requestHandler(request, response, injector, RouterError.from(e, 500));
      }
      let result = JSON.stringify({
        message: error.getMessage(),
        stack: error.stack.split("\n"),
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
   * Created routes with the promises already awaited, invalidated whenever a rule is added.
   *
   * Also rebuilds the per method index. `methodIndex` stays undefined when any rule has no
   * method, which makes `parseRequest` scan the full list instead of risking a skipped rule.
   */
  private async getResolvedRoutes(): Promise<Array<ICreatedRoute>> {
    if (this.resolvedRoutes === undefined || this.resolvedRoutes.length !== this.routes.length) {
      this.resolvedRoutes = await Promise.all(this.routes);
      this.methodIndex = this.buildMethodIndex(this.resolvedRoutes);
    }
    return this.resolvedRoutes;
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
      method: config?.method
    };
  }
}
