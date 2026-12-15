import type {Method} from "@typeix/di";
import {Injectable, Interceptor, AsyncInterceptor} from "@typeix/di";
import {getTelemetry, runInTelemetrySpan} from "@typeix/router";
import {CacheHub} from "../hub";
import {CacheOperation} from "./types";

/**
 * @since 9.7.0
 * @class
 * @name CacheReadInterceptor
 *
 * @description
 * Read-through caching for `@Cached`.
 *
 * Three details decide whether this works at all, and all three were measured rather than assumed:
 *
 * - a hit must call `method.transform(value)` and **never** `method.invoke()`. The DI executor
 *   runs every interceptor and then invokes the handler; the only way to skip it is to pre-fill its
 *   result, which is what `transform` does.
 * - the single flight wraps `method.invoke()`, so two concurrent callers run the handler once.
 * - the interceptor is rebuilt per request for a controller, so it holds no state; everything lives
 *   on the hub.
 */
@Injectable()
export class CacheReadInterceptor implements Interceptor {

  @AsyncInterceptor()
  async invoke(method: Method): Promise<any> {
    const hub: CacheHub = method.injector.get(CacheHub);
    const operation: CacheOperation = method.decoratorArgs;
    return await runInTelemetrySpan(
      getTelemetry(method.injector),
      `cache.read ${operation.policy}`,
      {
        kind: "internal",
        attributes: {
          "cache.policy": operation.policy,
          "cache.operation": "read",
          "cache.operation.method": operation.method
        }
      },
      async span => {
        const result = await hub.read(
          operation.policy,
          operation,
          method.methodArgs
        );
        try {
          span?.setAttribute("cache.hit", result.hit);
          if (result.hit && result.negative === true) {
            span?.setAttribute("cache.negative", true);
          }
        } catch {
          /** telemetry must never change a cache outcome */
        }
        if (result.hit) {
          return method.transform(result.value);
        }
        const outcome = await hub.remember(
          operation.policy,
          operation,
          method.methodArgs,
          () => method.invoke()
        );
        return finish(method, outcome.value);
      }
    );
  }
}

/**
 * @since 9.7.0
 * @function
 * @name finish
 *
 * @description
 * Hand a value back without letting the executor run the method a second time.
 *
 * `transform(undefined)` re-opens the executor's "not computed yet" gate, because `invoke()` is
 * guarded on `isUndefined(result)`. A method returning `undefined` is therefore returned through
 * `invoke()` - already run and memoised - and never transformed.
 */
export function finish(method: Method, value: any): any {
  return value === undefined ? method.invoke() : method.transform(value);
}
