import {Injectable, Injector} from "@typeix/di";
import type {IRouteConfig} from "@typeix/resty";
import {getRequest, getResponse, IRoute, IResolvedRoute, RouteConfig} from "@typeix/resty";
/** `URI` is exported by the router but not re-exported by resty, and resty-security already depends on the router */
import {URI} from "@typeix/router";
import {CorsConfig, corsHeaders} from "./cors";
import {appendVary} from "./headers";

/**
 * @since 9.2.0
 * @class
 * @name CorsPreflightRule
 * @constructor
 *
 * @description
 * Answer a CORS preflight.
 *
 * A preflight is an `OPTIONS` request that carries no matching route: `RouteRule.parseRequest`
 * requires the method to be equal, and `Router#parseRequest` only walks the rules of that method, so
 * `OPTIONS /articles` against a `GET /articles` route finds nothing and throws a 404 **before any
 * interceptor runs**. A CORS layer living in the guard chain therefore answers real requests but
 * never a preflight, and the browser never sends the real request.
 *
 * The rule is registered in the router's `OPTIONS` bucket, so it runs before that 404. It claims a
 * request **only** when it is a real preflight - `OPTIONS` with both `Origin` and
 * `Access-Control-Request-Method` - so a plain `OPTIONS` request still reaches an application's own
 * `@OPTIONS` handler.
 *
 * @since 9.2.0
 * @class
 * @name CorsPreflightRule
 * @constructor
 *
 * @example
 * router.addRule(CorsPreflightRule, {
 *   path: "*",
 *   method: "OPTIONS",
 *   handler: injector => answerPreflight(injector, cors),
 *   injector: new Injector()
 * });
 */
@Injectable()
export class CorsPreflightRule implements IRoute {
  /**
   * Property injection, not constructor parameters: `Router#addRule` takes a `TRoute`, which is
   * `new () => IRoute`, the same reason `RouteRule` declares its config this way.
   */
  @RouteConfig() private readonly config: IRouteConfig;

  /**
   * Answer a preflight, and decline anything else.
   *
   * Requiring both headers is what keeps this rule from shadowing an application's own `OPTIONS`
   * handler: a plain `OPTIONS` carries neither.
   *
   * @param uri parsed url
   * @param method request method
   * @param headers request headers
   * @returns a resolved route for a preflight, otherwise undefined so the router keeps looking
   */
  async parseRequest(uri: URI, method: string, headers: Record<string, any> = {}): Promise<IResolvedRoute> {
    const isPreflight = method.toUpperCase() === "OPTIONS" &&
      headerOf(headers, "origin") !== undefined &&
      headerOf(headers, "access-control-request-method") !== undefined;
    if (!isPreflight) {
      return undefined as unknown as IResolvedRoute;
    }
    return {
      path: uri.pathname,
      method,
      params: {},
      headers,
      url: uri,
      injector: this.config.injector as Injector,
      /** the handler is supplied by `addRule`, because it closes over the policy */
      handler: this.config.handler
    };
  }
}

/**
 * @since 9.1.0
 * Write the preflight response.
 *
 * `204` when the origin is allowed, `403` when it is not — and in that case without an
 * `access-control-allow-origin`, which is what makes the browser withhold the response.
 *
 * @param injector handler injector, with the request and response bound
 * @param cors the policy
 */
export function answerPreflight(injector: Injector | any, cors: CorsConfig): void {
  const request = getRequest(injector);
  const response = getResponse(injector);
  const headers = corsHeaders(
    cors,
    headerOf(request.headers, "origin"),
    "OPTIONS",
    request.headers
  );
  if (headers === null) {
    /** no origin: not a cross-origin request, and no route either */
    response.statusCode = 404;
    response.end();
    return;
  }
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "vary") {
      appendVary(response, value);
      continue;
    }
    response.setHeader(name, value);
  }
  response.statusCode = headers["access-control-allow-origin"] === undefined ? 403 : 204;
  response.end();
}

/**
 * Read a header without caring about its casing.
 * @param headers request headers
 * @param name lower-case header name
 */
function headerOf(headers: Record<string, any>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) {
      continue;
    }
    return Array.isArray(value) ? String(value[0]) : value === undefined ? undefined : String(value);
  }
  return undefined;
}
