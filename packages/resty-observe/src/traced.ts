import {Injectable} from "@typeix/di";
import {
  addRequestInterceptor,
  getTelemetry,
  InterceptedRequest,
  RequestInterceptor,
  TelemetrySpan
} from "@typeix/resty";

/**
 * Span kind, as the resty telemetry contract spells it.
 */
export type TracedKind = "internal" | "client" | "server";

/**
 * Attributes recorded when the span starts: a static record, or a function of the matched request.
 */
export type TracedAttributes =
  Record<string, any> | ((request: InterceptedRequest) => Record<string, any>);

/**
 * Options of the `@Traced` decorator.
 */
export interface TracedOptions {
  /** span kind, default `internal` */
  kind?: TracedKind;
  /** attributes recorded at span start; a request function can read route params and the URL */
  attributes?: TracedAttributes;
  /** attributes added after the handler returned, e.g. from the returned value */
  resultAttributes?: (result: any, request: InterceptedRequest) => Record<string, any>;
  /** attributes added when the handler threw, e.g. to classify the failure */
  errorAttributes?: (error: unknown, request: InterceptedRequest) => Record<string, any>;
}

/**
 * The arguments the interceptor reads off `InterceptedRequest.args`.
 */
interface TracedArgs extends TracedOptions {
  name: string;
}

/**
 * Resolve the start attributes, returning `undefined` when the function throws.
 * @param attributes static record or request function
 * @param request the intercepted request
 */
function safeAttributes(
  attributes: TracedAttributes | undefined,
  request: InterceptedRequest
): Record<string, any> | undefined {
  if (attributes === undefined) {
    return undefined;
  }
  try {
    return typeof attributes === "function" ? attributes(request) : attributes;
  } catch {
    return undefined;
  }
}

/**
 * Resolve attributes derived from the handler result, returning `undefined` when the function throws.
 * @param resolver result attributes resolver
 * @param result the handler result
 * @param request the intercepted request
 */
function safeResultAttributes(
  resolver: TracedOptions["resultAttributes"],
  result: any,
  request: InterceptedRequest
): Record<string, any> | undefined {
  if (resolver === undefined) {
    return undefined;
  }
  try {
    return resolver(result, request);
  } catch {
    return undefined;
  }
}

/**
 * Resolve attributes describing the thrown error, returning `undefined` when the function throws.
 * @param resolver error attributes resolver
 * @param error the thrown error
 * @param request the intercepted request
 */
function safeErrorAttributes(
  resolver: TracedOptions["errorAttributes"],
  error: unknown,
  request: InterceptedRequest
): Record<string, any> | undefined {
  if (resolver === undefined) {
    return undefined;
  }
  try {
    return resolver(error, request);
  } catch {
    return undefined;
  }
}

/**
 * Copy resolved attributes onto the span.
 * @param span the span, if telemetry is available
 * @param attributes resolved attributes
 */
function applyAttributes(span: TelemetrySpan | undefined, attributes: Record<string, any> | undefined): void {
  if (span === undefined || attributes === undefined) {
    return;
  }
  for (const [key, value] of Object.entries(attributes)) {
    span.setAttribute(key, value);
  }
}

/**
 * @since 9.8.0
 * @class
 * @name TracedInterceptor
 *
 * @description
 * Wrap a route handler in a span.
 *
 * This is a **request interceptor**, the same hook `@BodyAsBufferInterceptor` and the security
 * package use. The `@Traced` decorator records it on the controller method with
 * `addRequestInterceptor`, so the span is declared where the route is declared rather than inside
 * the service — the service keeps no telemetry code and no injector.
 *
 * **What the interceptor can see.** It runs before `@Body()` and `@Query()` are resolved (those are
 * bound immediately before the handler), so `attributes` can read `request.route.params`,
 * `request.route.url.searchParams` and the headers, but not the parsed body. Values that depend on
 * the result belong in `resultAttributes`; failures are classified in `errorAttributes`.
 *
 * **Telemetry never changes the outcome.** A missing provider, a tracer whose `startSpan` throws,
 * an attribute function that throws or a span method that throws are all swallowed: the handler
 * still runs, its result or error is untouched, and the span is ended in `finally`.
 */
@Injectable()
export class TracedInterceptor implements RequestInterceptor {

  /**
   * Start a span, run the handler and close the span with the matching outcome.
   *
   * The span is ended in `finally` and an error is recorded with `recordException` plus an error
   * status before it is rethrown, so the annotated span tells the same story as the server span.
   *
   * @param request the intercepted request; `request.args` carries the decorator options
   */
  async invoke(request: InterceptedRequest): Promise<any> {
    const config: TracedArgs = (request.args ?? {}) as TracedArgs;
    const name = typeof config.name === "string" && config.name.length > 0 ? config.name : "route";
    let span: TelemetrySpan | undefined;
    try {
      const attributes = safeAttributes(config.attributes, request);
      span = getTelemetry(request.injector)?.startSpan(name, {
        kind: config.kind ?? "internal",
        attributes
      });
    } catch {
      span = undefined;
    }
    const safely = (action: () => void): void => {
      try {
        action();
      } catch {
        /** telemetry must never change the outcome of the work it observes */
      }
    };
    try {
      const result = await request.handler();
      safely(() => applyAttributes(span, safeResultAttributes(config.resultAttributes, result, request)));
      safely(() => span?.setStatus({code: "ok"}));
      return result;
    } catch (error) {
      safely(() => applyAttributes(span, safeErrorAttributes(config.errorAttributes, error, request)));
      safely(() => span?.recordException(error));
      safely(() => span?.setStatus({
        code: "error",
        message: error instanceof Error ? error.message : String(error)
      }));
      throw error;
    } finally {
      safely(() => span?.end());
    }
  }
}

/**
 * One `@Traced` decoration per method.
 *
 * `InterceptedRequest.handler` is the executor's `invoke`, which runs the final handler directly.
 * Once an interceptor calls it and returns a defined result the executor stops walking the steps,
 * so a second request interceptor on the same method never runs. Refusing the decoration at
 * definition time makes that visible instead of silently dropping one of the two spans.
 */
const decorated: WeakMap<object, Set<string | symbol>> = new WeakMap();

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name Traced
 *
 * @description
 * Annotate a route handler with a span.
 *
 * Registers `TracedInterceptor` as a request interceptor through `addRequestInterceptor`. The
 * `name` is the span name; `kind` defaults to `internal`; `attributes` runs before the handler and
 * `resultAttributes` / `errorAttributes` run after it, depending on the outcome.
 *
 * The span is started through the `TELEMETRY` contract, not through OpenTelemetry directly, so it
 * works with any provider published under that token.
 *
 * **Constraints of a request interceptor:**
 * - `attributes` runs before `@Body()` / `@Query()` are resolved, so it cannot read the parsed body;
 *   use `resultAttributes` or `errorAttributes` for values derived from the payload.
 * - Calling `request.handler()` runs the final handler and a defined return ends the interceptor
 *   chain, so a global interceptor that returns a result can prevent controller-level `@Traced`
 *   spans from running.
 * - One `@Traced` per method: a second decoration on the same method throws at definition time.
 * - Spans are root spans unless the active trace context is propagated by the provider.
 *
 * @param name span name, e.g. `"orders.place"`
 * @param options kind, start attributes, result attributes and error attributes
 *
 * @example
 * \@GET("orders/<id>")
 * \@Traced("orders.find", {attributes: request => ({"order.id": request.route.params.id})})
 * async find(\@PathParam("id") id: string): Promise<Order> { ... }
 */
export function Traced(name: string, options: TracedOptions = {}): MethodDecorator {
  if (typeof name !== "string" || name.length === 0) {
    throw new Error("@Traced: a span name is required");
  }
  return (target: any, propertyKey: string | symbol, descriptor: PropertyDescriptor): void => {
    if (descriptor === undefined || typeof descriptor.value !== "function") {
      throw new Error(
        `@Traced on ${target.constructor.name}#${String(propertyKey)} is not a method - ` +
        "a getter, a setter and a field cannot be intercepted"
      );
    }
    const seen = decorated.get(target) ?? new Set<string | symbol>();
    if (seen.has(propertyKey)) {
      throw new Error(
        `@Traced on ${target.constructor.name}#${String(propertyKey)} is declared more than once - ` +
        "resty stops at the first request interceptor that returns a result, so the second span would never run"
      );
    }
    seen.add(propertyKey);
    decorated.set(target, seen);
    const decorate = addRequestInterceptor(TracedInterceptor, {name, ...options});
    decorate(target, propertyKey, descriptor);
  };
}
