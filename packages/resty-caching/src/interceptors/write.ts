import type {Method} from "@typeix/di";
import {AsyncInterceptor, Injectable, Interceptor} from "@typeix/di";
import {getTelemetry, runInTelemetrySpan} from "@typeix/router";
import {CacheHub} from "../hub";
import {CacheOperation} from "./types";
import {finish} from "./read";

/**
 * @since 9.7.0
 * @class
 * @name CacheWriteInterceptor
 *
 * @description
 * Write-through caching for `@CacheWrite`.
 *
 * The value written is the method's own result, so an update path refreshes the cache with what the
 * database actually stored - not with what the caller sent, which may differ (defaults, triggers,
 * server-side timestamps).
 *
 * A failing write path hurts more than a stale read, so the entry is evicted when the method throws
 * unless `dropOnError: false` says the value is still valid. The eviction uses the same key
 * function, which is why `@CacheWrite` and `@Cached` must build byte-identical keys - one
 * `buildKey` does it for both.
 */
@Injectable()
export class CacheWriteInterceptor implements Interceptor {

  @AsyncInterceptor()
  async invoke(method: Method): Promise<any> {
    const hub: CacheHub = method.injector.get(CacheHub);
    const operation: CacheOperation = method.decoratorArgs;
    return await runInTelemetrySpan(
      getTelemetry(method.injector),
      `cache.write ${operation.policy}`,
      {
        kind: "internal",
        attributes: {
          "cache.policy": operation.policy,
          "cache.operation": "write",
          "cache.operation.method": operation.method
        }
      },
      async span => {
        let value: any;
        try {
          value = await method.invoke();
        } catch (error) {
          if (operation.dropOnError !== false) {
            await hub.drop(operation.policy, {key: operation.key}, method.methodArgs);
          }
          throw error;
        }
        if (value !== undefined) {
          await hub.write(
            operation.policy,
            operation,
            method.methodArgs,
            value
          );
          try {
            span?.setAttribute("cache.written", true);
          } catch {
            /** telemetry must never change a cache outcome */
          }
        }
        return finish(method, value);
      }
    );
  }
}

/**
 * @since 9.7.0
 * @class
 * @name CacheDropInterceptor
 *
 * @description
 * Invalidation for `@CacheDrop`.
 *
 * `before: true` evicts first, for a delete that must not leave a readable entry behind when it
 * fails half way. The default is after, so a rejected operation does not throw away a good entry.
 *
 * The drop is by `key`, by `tags`, or - only when `allEntries: true` says so out loud - the whole
 * policy. There is no implicit flush: a forgotten option used to mean a wiped cache.
 */
@Injectable()
export class CacheDropInterceptor implements Interceptor {

  @AsyncInterceptor()
  async invoke(method: Method): Promise<any> {
    const hub: CacheHub = method.injector.get(CacheHub);
    const operation: CacheOperation = method.decoratorArgs;
    return await runInTelemetrySpan(
      getTelemetry(method.injector),
      `cache.drop ${operation.policy}`,
      {
        kind: "internal",
        attributes: {
          "cache.policy": operation.policy,
          "cache.operation": "drop",
          "cache.operation.method": operation.method,
          "cache.before": operation.before === true
        }
      },
      async () => {
        if (operation.before === true) {
          await hub.drop(operation.policy, operation, method.methodArgs);
        }
        const value = await method.invoke();
        if (operation.before !== true) {
          await hub.drop(operation.policy, operation, method.methodArgs);
        }
        return finish(method, value);
      }
    );
  }
}
