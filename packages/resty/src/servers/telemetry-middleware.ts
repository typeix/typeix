import {
  getRouteInfo,
  getTelemetry,
  runInTelemetrySpan,
  Telemetry
} from "@typeix/router";
import {
  GlobalMiddleware,
  createGlobalMiddleware,
  registerGlobalMiddleware
} from "@typeix/router/internal";

/**
 * Routers this package already registered telemetry middleware on.
 * Keeps a second `pipeServer` on the same graph from registering a duplicate span middleware.
 */
const registeredRouters = new WeakSet<object>();

/**
 * The request pathname without query or fragment.
 * @param url the raw request url
 */
function pathnameOf(url: unknown): string {
  const raw = typeof url === "string" ? url : "";
  const path = raw.split("?")[0].split("#")[0];
  return path.length > 0 ? path : "/";
}

/**
 * Run telemetry work without ever changing the request outcome.
 * @param action the telemetry operation
 */
function safely(action: () => void): void {
  try {
    action();
  } catch {
    /** telemetry must never change request behaviour */
  }
}

/**
 * Internal telemetry global middleware.
 *
 * This is the only global middleware implementation: it starts the server span before routing, so
 * unmatched routes and preflights are covered too, and closes it after the response is written.
 * Nested `@TracedRequest`, `@TracedMethod`, AI and tool spans receive this span's context through `runInTelemetrySpan`.
 *
 * @internal
 * @param resolveTelemetry reads the application's telemetry provider
 */
export function createTelemetryGlobalMiddleware(
  resolveTelemetry: () => Telemetry | undefined
): GlobalMiddleware {
  return async (context, next) => {
    const telemetry = resolveTelemetry();
    if (telemetry === undefined) {
      await next();
      return;
    }
    const request: any = context.request;
    const response: any = context.response;
    const method = String(request.method ?? "").toUpperCase();
    const pathname = pathnameOf(request.url);
    await runInTelemetrySpan(
      telemetry,
      `HTTP ${method} ${pathname}`.trim(),
      {
        kind: "server",
        attributes: {
          "http.request.method": method,
          "url.path": pathname
        }
      },
      async (span) => {
        await next();
        const routeInfo = (context.route as any)?.__typeixRouteInfo ?? getRouteInfo(context.injector);
        if (context.route?.path !== undefined) {
          safely(() => span?.setAttribute("http.route", context.route?.path));
        }
        if (routeInfo !== undefined) {
          safely(() => {
            span?.setAttribute("typeix.controller", routeInfo.controller);
            span?.setAttribute("typeix.handler", routeInfo.handler);
          });
        }
        safely(() => span?.setAttribute("http.response.status_code", response.statusCode));
        if (context.error !== undefined) {
          safely(() => {
            span?.recordException(context.error);
            span?.setStatus({
              code: "error",
              message: context.error instanceof Error ? context.error.message : String(context.error)
            });
          });
        } else {
          safely(() => span?.setStatus({code: response.statusCode >= 500 ? "error" : "ok"}));
        }
      }
    );
  };
}

/**
 * Register the telemetry global middleware on a router instance.
 *
 * Registered only when a telemetry provider exists; with no provider the request path keeps the
 * same cost as before telemetry existed.
 *
 * @internal
 * @param router the router of the application being piped
 * @param moduleInjector the graph the telemetry provider was published on
 */
export function registerTelemetryGlobalMiddleware(router: object, moduleInjector: any): void {
  if (registeredRouters.has(router)) {
    return;
  }
  if (getTelemetry(moduleInjector) === undefined) {
    return;
  }
  registerGlobalMiddleware(
    router,
    createGlobalMiddleware("telemetry", createTelemetryGlobalMiddleware(() => getTelemetry(moduleInjector)))
  );
  registeredRouters.add(router);
}
