import type {Method} from "@typeix/di";
import {AsyncInterceptor, Injectable, Interceptor, createMethodInterceptor} from "@typeix/di";
import {getTelemetry, runInTelemetrySpan, TelemetrySpan} from "@typeix/resty";
import {TracedAttributes, TracedKind} from "./traced";

/**
 * Attributes recorded at the start of a method span: a static record, or a function of the
 * intercepted method.
 */
export type TracedMethodAttributes =
  Record<string, any> | ((method: Method) => Record<string, any>);

/**
 * Options of the `@TracedMethod` decorator.
 */
export interface TracedMethodOptions {
  /** span kind, default `internal` */
  kind?: TracedKind;
  /** attributes recorded at span start; a function receives the intercepted method */
  attributes?: TracedMethodAttributes;
  /** attributes added after the method returned */
  resultAttributes?: (result: any, method: Method) => Record<string, any>;
  /** attributes added when the method threw */
  errorAttributes?: (error: unknown, method: Method) => Record<string, any>;
}

interface TracedMethodArgs extends TracedMethodOptions {
  name: string;
}

function resolveAttributes(
  attributes: TracedMethodAttributes | undefined,
  method: Method
): Record<string, any> | undefined {
  if (attributes === undefined) {
    return undefined;
  }
  try {
    return typeof attributes === "function" ? attributes(method) : attributes;
  } catch {
    return undefined;
  }
}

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
 * @name TracedMethodInterceptor
 *
 * @description
 * DI method interceptor behind `@TracedMethod`.
 *
 * Wraps any injector-built class method — a controller action or a service method reached through
 * the injector — in a child span of the active request, job or RPC span. The span starts through
 * the `TELEMETRY` contract and always ends; attribute resolution and span failures are swallowed.
 */
@Injectable()
export class TracedMethodInterceptor implements Interceptor {

  /**
   * Start a span around `method.invoke()`, record the outcome and return the result unchanged.
   *
   * @param method the intercepted method
   */
  @AsyncInterceptor()
  async invoke(method: Method): Promise<any> {
    const config: TracedMethodArgs = (method.decoratorArgs ?? {}) as TracedMethodArgs;
    const name = typeof config.name === "string" && config.name.length > 0 ? config.name : "method";
    const safely = (action: () => void): void => {
      try {
        action();
      } catch {
        /** telemetry must never change the outcome of the work it observes */
      }
    };
    return await runInTelemetrySpan(
      getTelemetry(method.injector),
      name,
      {
        kind: config.kind ?? "internal",
        attributes: resolveAttributes(config.attributes, method)
      },
      async (span) => {
        try {
          const result = await method.invoke();
          safely(() => {
            if (config.resultAttributes !== undefined) {
              applyAttributes(span, config.resultAttributes(result, method));
            }
          });
          safely(() => span?.setStatus({code: "ok"}));
          return result;
        } catch (error) {
          safely(() => {
            if (config.errorAttributes !== undefined) {
              applyAttributes(span, config.errorAttributes(error, method));
            }
          });
          throw error;
        }
      }
    );
  }
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name TracedMethod
 *
 * @description
 * Add a span around a method through the DI method interceptor.
 *
 * Unlike `@TracedRequest`, which is a resty request interceptor and only wraps route handlers
 * inside the HTTP interceptor chain, `@TracedMethod` is a `@typeix/di` method interceptor: it works
 * on any injector-built class, including services outside a route. The method must return a
 * `Promise` (an `async` method, or one whose declared return type is `Promise`), because the DI
 * executor does not await a synchronous chain; a synchronous method is refused at decoration time.
 *
 * It may be combined with other method interceptors (each runs its own span). Spans nest under the
 * active request, job, record or RPC span when one exists.
 *
 * @param name span name, e.g. `"orders.find"`
 * @param options kind, start attributes, result and error attributes
 *
 * @example
 * \@Injectable()
 * class OrdersService {
 *   \@TracedMethod("orders.find", {attributes: method => ({"order.id": method.methodArgs[0]})})
 *   async find(id: string): Promise<Order> { return this.repo.find(id); }
 * }
 */
export function TracedMethod(name: string, options: TracedMethodOptions = {}): MethodDecorator {
  if (typeof name !== "string" || name.length === 0) {
    throw new Error("@TracedMethod: a span name is required");
  }
  return (target: any, propertyKey: string | symbol, descriptor: PropertyDescriptor): void => {
    const owner = `${target.constructor.name}#${String(propertyKey)}`;
    if (descriptor === undefined || typeof descriptor.value !== "function") {
      throw new Error(
        `@TracedMethod on ${owner} is not a method - a getter, a setter and a field cannot be intercepted`
      );
    }
    const isAsync = descriptor.value.constructor.name === "AsyncFunction" ||
      Reflect.getMetadata("design:returntype", target, propertyKey) === Promise;
    if (!isAsync) {
      throw new Error(
        `@TracedMethod on ${owner} needs a Promise-returning method - ` +
        "a synchronous method would return a Promise where the declaration says otherwise"
      );
    }
    const decorate = createMethodInterceptor(TracedMethod, TracedMethodInterceptor as any, {name, ...options});
    decorate(target, propertyKey, descriptor);
  };
}

export type {TracedAttributes};
