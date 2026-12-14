import {AsyncLocalStorage} from "node:async_hooks";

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
  [key: string]: any;
  controller?: string;
  handler?: string;
  method?: string;
  path?: string;
}

/**
 * @since 9.8.0
 * @interface
 * @name TelemetryContext
 *
 * @description
 * An opaque parent handle owned by the telemetry provider. The provider decides what `value`
 * carries (an OpenTelemetry context, a parent span, ...); core only passes it back.
 */
export interface TelemetryContext {
  value?: unknown;
}

/**
 * @since 9.8.0
 * @interface
 * @name TelemetrySpanOptions
 */
export interface TelemetrySpanOptions {
  kind?: "server" | "client" | "internal";
  attributes?: Record<string, any>;
  /** explicit parent span context; defaults to the context active in the current async chain */
  parent?: TelemetryContext;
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
  /** context handle of this span, for starting children explicitly */
  context?(): TelemetryContext;
}

/**
 * @since 9.8.0
 * @interface
 * @name Telemetry
 */
export interface Telemetry {
  startSpan(name: string, options?: TelemetrySpanOptions): TelemetrySpan;
}

interface TelemetryScope {
  telemetry?: Telemetry;
  context?: TelemetryContext;
}

/**
 * Framework-owned async context.
 *
 * Kept here instead of relying on OpenTelemetry's global context manager: a provider passed as a
 * `tracerProvider` without `provider.register()` leaves `@opentelemetry/api` on its no-op context
 * manager, so `context.with` would silently not propagate. Core controls propagation itself and
 * passes an explicit parent to the provider.
 */
const telemetryStorage = new AsyncLocalStorage<TelemetryScope>();

/**
 * Run a unit of work inside a telemetry span.
 *
 * When a telemetry provider is available a span is started, the callback runs with that span's
 * context active for nested calls, and the span is ended in `finally`. A provider failure, a
 * throwing `startSpan` or a throwing span method never changes the callback's result or error.
 * The span status is not set on success, so a caller can still classify the outcome.
 *
 * @param telemetry the provider, when one is published
 * @param name span name
 * @param options span kind, attributes and optional explicit parent
 * @param fn the work to run inside the span
 * @since 9.8.0
 */
export async function runInTelemetrySpan<T>(
  telemetry: Telemetry | undefined,
  name: string,
  options: TelemetrySpanOptions,
  fn: (workSpan: TelemetrySpan | undefined) => Promise<T> | T
): Promise<T> {
  const parent = options.parent ?? telemetryStorage.getStore()?.context;
  let span: TelemetrySpan | undefined;
  if (telemetry !== undefined) {
    try {
      span = telemetry.startSpan(name, {...options, ...(parent === undefined ? {} : {parent})});
    } catch {
      span = undefined;
    }
  }
  let context: TelemetryContext | undefined;
  try {
    context = span?.context?.();
  } catch {
    context = undefined;
  }
  if (context === undefined && span !== undefined) {
    context = {value: span};
  }
  if (context === undefined) {
    context = parent;
  }
  const run = async (): Promise<T> => {
    try {
      return await fn(span);
    } catch (error) {
      try {
        span?.recordException(error);
        span?.setStatus({
          code: "error",
          message: error instanceof Error ? error.message : String(error)
        });
      } catch {
        /** telemetry must never change the outcome */
      }
      throw error;
    } finally {
      try {
        span?.end();
      } catch {
        /** telemetry must never change the outcome */
      }
    }
  };
  if (telemetry === undefined && context === undefined) {
    return await run();
  }
  return await telemetryStorage.run({telemetry, context}, run);
}

/**
 * The telemetry provider active in the current async chain, if any.
 * @since 9.8.0
 */
export function currentTelemetry(): Telemetry | undefined {
  return telemetryStorage.getStore()?.telemetry;
}

/**
 * The context active in the current async chain, if any.
 * @since 9.8.0
 */
export function currentTelemetryContext(): TelemetryContext | undefined {
  return telemetryStorage.getStore()?.context;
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
