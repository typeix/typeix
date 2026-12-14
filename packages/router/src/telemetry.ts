/**
 * Injector key of the optional telemetry provider.
 *
 * A package publishes a {@link Telemetry} under this key on the shared injector; when nothing is
 * published the router and the resty-ai route wrapper behave exactly as before.
 *
 * @since 9.8.0
 */
export const TELEMETRY = "@typeix:telemetry";

/**
 * Injector key of the current route's descriptive information.
 * @since 9.8.0
 */
export const ROUTE_INFO = "@typeix:routeInfo";

/**
 * @since 9.8.0
 * @interface
 * @name RouteInfo
 */
export interface RouteInfo {
  controller?: string;
  handler?: string;
  method?: string;
  path?: string;
  [key: string]: any;
}

/**
 * @since 9.8.0
 * @interface
 * @name TelemetrySpanOptions
 */
export interface TelemetrySpanOptions {
  kind?: "server" | "client" | "internal";
  attributes?: Record<string, any>;
}

/**
 * @since 9.8.0
 * @interface
 * @name TelemetrySpan
 */
export interface TelemetrySpan {
  setAttribute(key: string, value: any): void;
  recordException(error: unknown): void;
  setStatus(status: {code: "ok" | "error"; message?: string}): void;
  end(): void;
}

/**
 * @since 9.8.0
 * @interface
 * @name Telemetry
 */
export interface Telemetry {
  startSpan(name: string, options?: TelemetrySpanOptions): TelemetrySpan;
}

/**
 * Look a token up on an injector and its parent chain.
 *
 * `Injector.has` only checks the injector's own providers, so a token published on the shared
 * injector is reached through `getParent()` rather than `has()`.
 *
 * @param injector starting injector
 * @param key the token
 */
function lookup(injector: any, key: any): any {
  const seen = new Set<any>();
  let current: any = injector;
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current);
    try {
      if (typeof current.has === "function" && current.has(key)) {
        return current.get(key);
      }
      if (typeof current.getSharedInjector === "function") {
        const shared: any = current.getSharedInjector();
        if (shared !== undefined && shared !== null && shared.has(key)) {
          return shared.get(key);
        }
      }
    } catch {
      /** a broken chain or failing provider lookup falls through to the next parent */
    }
    current = typeof current.getParent === "function" ? current.getParent() : undefined;
  }
  return undefined;
}

/**
 * Read the telemetry provider visible from an injector, if any.
 * @param injector request or application injector
 * @since 9.8.0
 */
export function getTelemetry(injector: any): Telemetry | undefined {
  const value = lookup(injector, TELEMETRY);
  return value === undefined || value === null ? undefined : value;
}

/**
 * Read the route information of the current request, if a route handler published it.
 * @param injector request injector
 * @since 9.8.0
 */
export function getRouteInfo(injector: any): RouteInfo | undefined {
  return lookup(injector, ROUTE_INFO);
}
