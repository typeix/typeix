import {Injector} from "@typeix/di";
import {URLSearchParams} from "url";

/**
 * @since 7.0.0
 * @interface
 * @name URI
 *
 * @description
 * Parsed URL
 */
export interface URI {
  pathname: string;
  hash?: string;
  host?: string;
  href?: string;
  origin?: string;
  authority?: string;
  port?: string;
  protocol?: string;
  search?: string;
  searchParams?: URLSearchParams;
}

/**
 * @since 7.0.0
 * @interface
 * @name IRouteHandler
 *
 * @description
 * Route handler
 */
export declare type IRouteHandler = (injector: Injector, route: IResolvedRoute) => any;

/**
 * @since 7.0.0
 * @interface
 * @name IRoute
 *
 * @description
 * Route definition
 */
export interface IRoute {
  /**
   * Match a request against this rule.
   *
   * Asynchronous by contract: a custom rule is allowed to resolve a route dynamically
   * (database, config service, feature flag) before answering.
   */
  parseRequest(uri: URI, method: string, headers: { [key: string]: any }): Promise<IResolvedRoute | null>;
}

export interface ICreatedRoute {
  rule: IRoute;
  injector: Injector;
  /**
   * Http method this rule answers, taken from the rule config.
   *
   * Undefined for a custom IRoute added without a config, which makes the router fall back to
   * scanning every rule so no rule is ever skipped.
   */
  method?: string;
  /**
   * Path template from the route config, used to index a plain {@link RouteRule} by its literal
   * leading segments. Custom rules without it are always kept as candidates.
   */
  path?: string;
}
/**
 * @since 7.0.0
 * @type
 * @name TRoute
 *
 * @description
 * TRoute declaration for type constructor
 */
export declare type TRoute = {
  new(): IRoute;
};

/**
 * @since 7.0.0
 * @interface
 * @name IRouteConfig
 *
 * @description
 * Route rule definition
 */
export interface IRouteConfig {
  path: string;
  handler: IRouteHandler;
  injector?: Injector;
  method: string;
}

/**
 * @since 7.0.0
 * @interface
 * @name IResolvedRoute
 *
 * @description
 * Resolver of route
 */
export interface IResolvedRoute extends IRouteConfig {
  params: { [key: string]: string };
  injector: Injector;
  headers: { [key: string]: any };
  url: URI;
  /**
   * The registered rule instance that matched this request. Stable for the lifetime of the
   * router, unlike the resolved route object which is rebuilt per request.
   */
  rule?: IRoute;
  /**
   * The configured route template, e.g. `/users/<id>`, when it is known.
   */
  template?: string;
}


