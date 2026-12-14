import {IncomingMessage, ServerResponse} from "http";
import {Http2ServerRequest, Http2ServerResponse} from "http2";
import {Injector} from "@typeix/di";
import {IResolvedRoute} from "../iroute";

/**
 * The only owner allowed to register a global middleware.
 *
 * Global middleware is a typeix internal extension point: telemetry is the only implementation
 * shipped today. Application code has no supported way to register one.
 */
export type GlobalMiddlewareOwner = "telemetry";

/**
 * @internal
 * @interface
 * @name GlobalMiddlewareContext
 *
 * @description
 * One incoming request, before routing.
 */
export interface GlobalMiddlewareContext {
  request: IncomingMessage | Http2ServerRequest;
  response: ServerResponse | Http2ServerResponse;
  injector: Injector;
  /** set once the router matched a route */
  route?: IResolvedRoute;
  /** the error that ended a handler, when one was thrown */
  error?: unknown;
}

/**
 * @internal
 * @type
 * @name GlobalMiddleware
 *
 * @description
 * A server-wide middleware that runs before routing.
 *
 * Call `next()` to continue to the remaining middleware, routing and the handler. `next()` may be
 * called once per middleware.
 */
export type GlobalMiddleware = (
  context: GlobalMiddlewareContext,
  next: () => Promise<void>
) => Promise<void>;

/**
 * @internal
 * @interface
 * @name InternalGlobalMiddleware
 *
 * @description
 * A branded descriptor produced by `createGlobalMiddleware`. An object that did not come from that
 * function is rejected by `registerGlobalMiddleware`.
 */
export interface InternalGlobalMiddleware {
  readonly owner: GlobalMiddlewareOwner;
  readonly middleware: GlobalMiddleware;
}

const GLOBAL_MIDDLEWARE_BRAND = Symbol("@typeix:internal:global-middleware");
const registry = new WeakMap<object, Array<GlobalMiddleware>>();

interface BrandedGlobalMiddleware extends InternalGlobalMiddleware {
  readonly [GLOBAL_MIDDLEWARE_BRAND]: true;
}

/**
 * @internal
 * @function
 * @name createGlobalMiddleware
 *
 * @description
 * Brand a global middleware. Only `@typeix/router/internal` exposes this; application code is not
 * meant to import it.
 *
 * @param owner the registering subsystem, currently only `"telemetry"`
 * @param middleware the middleware function
 * @throws Error when the owner is not allowed or the middleware is not a function
 */
export function createGlobalMiddleware(
  owner: GlobalMiddlewareOwner,
  middleware: GlobalMiddleware
): InternalGlobalMiddleware {
  if (owner !== "telemetry") {
    throw new Error("@typeix/router: global middleware is an internal typeix API and only telemetry can register one");
  }
  if (typeof middleware !== "function") {
    throw new Error("@typeix/router: global middleware must be a function");
  }
  const branded: BrandedGlobalMiddleware = {
    owner,
    middleware,
    [GLOBAL_MIDDLEWARE_BRAND]: true
  };
  return branded;
}

/**
 * @internal
 * @function
 * @name registerGlobalMiddleware
 *
 * @description
 * Attach a branded middleware to a Router instance. `Router#pipe` consumes the registered list
 * when it attaches the request listener.
 *
 * @param target the Router instance
 * @param middleware a descriptor from `createGlobalMiddleware`
 * @throws Error when the descriptor is not branded or has an unexpected owner
 */
export function registerGlobalMiddleware(target: object, middleware: InternalGlobalMiddleware): void {
  if (target === null || typeof target !== "object") {
    throw new Error("@typeix/router: registerGlobalMiddleware requires a Router instance");
  }
  const branded = middleware as BrandedGlobalMiddleware | null | undefined;
  if (branded === null || typeof branded !== "object" ||
    branded[GLOBAL_MIDDLEWARE_BRAND] !== true || branded.owner !== "telemetry") {
    throw new Error(
      "@typeix/router: global middleware is an internal typeix API; only branded telemetry middleware can be registered"
    );
  }
  const list = registry.get(target) ?? [];
  list.push(branded.middleware);
  registry.set(target, list);
}

/**
 * @internal
 * @function
 * @name getRegisteredGlobalMiddleware
 *
 * @description
 * The middleware registered for a Router instance, in registration order.
 *
 * @param target the Router instance
 */
export function getRegisteredGlobalMiddleware(target: object): Array<GlobalMiddleware> {
  return (registry.get(target) ?? []).slice();
}

/**
 * @internal
 * @function
 * @name runGlobalMiddleware
 *
 * @description
 * Run the global middleware chain around a terminal operation, enforcing a single `next()` call
 * per middleware.
 *
 * @param middleware the chain
 * @param context the incoming request context
 * @param terminal routing and handler execution
 */
export async function runGlobalMiddleware(
  middleware: Array<GlobalMiddleware>,
  context: GlobalMiddlewareContext,
  terminal: () => Promise<void>
): Promise<void> {
  const chain = middleware.slice();
  let index = -1;
  const dispatch = async (position: number): Promise<void> => {
    if (position <= index) {
      throw new Error("@typeix/router: next() called multiple times in a global middleware");
    }
    index = position;
    const current = chain[position];
    if (current === undefined) {
      await terminal();
      return;
    }
    await current(context, () => dispatch(position + 1));
  };
  await dispatch(0);
}
