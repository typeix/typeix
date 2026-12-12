import {createMethodInterceptor} from "@typeix/di";
import {defineMetadata, getMetadata} from "@typeix/metadata";
import {CacheDropOptions, CacheReadOptions, CacheWriteOptions} from "../interfaces";
import {CacheReadInterceptor} from "../interceptors/read";
import {CacheDropInterceptor, CacheWriteInterceptor} from "../interceptors/write";
import {CacheOperation} from "../interceptors/types";

/**
 * Metadata key recording which caching operation a method already carries.
 *
 * Two operations on one method cannot work: every interceptor of a chain runs before the handler,
 * and the first that calls `transform()` decides the result. `@Cached` plus `@CacheWrite` on one
 * method would read and write the same key with an undefined order and no way to see it in a test.
 */
const OPERATION = "@typeix:caching:operation";

/**
 * @since 9.7.0
 * @decorator
 * @function
 * @name Cached
 *
 * @description
 * Serve a method result from the cache, and store it on a miss.
 *
 * The method must return a `Promise` - an `async` method, or one whose declared return type is
 * `Promise`. A synchronous method decorated with the caching interceptor does not fail; it returns
 * a `Promise` where an object is declared, because the DI executor never awaits a sync chain. That
 * is a silent type lie at the call site, so it is refused at decoration time instead.
 *
 * @param policy policy name declared in `@CachingConfiguration`
 * @param options key, tags, ttl, negative tmp, jitter
 *
 * @example
 * \@Cached<User>("user", {key: ([id]) => id, tags: ([id]) => [`user:${id}`]})
 * async find(id: string): Promise<User> { return this.repo.find(id); }
 */
export function Cached(policy: string, options: CacheReadOptions = {}): MethodDecorator {
  return define(Cached, CacheReadInterceptor, "read", policy, options);
}

/**
 * @since 9.7.0
 * @decorator
 * @function
 * @name CacheWrite
 *
 * @description
 * Store a method result, refreshing the entry an `@Cached` reads.
 *
 * @param policy policy name declared in `@CachingConfiguration`
 * @param options key, tags, ttl, jitter, `dropOnError`
 *
 * @example
 * \@CacheWrite<User>("user", {key: ([user]) => user.id})
 * async save(user: User): Promise<User> { return this.repo.save(user); }
 */
export function CacheWrite(policy: string, options: CacheWriteOptions = {}): MethodDecorator {
  return define(CacheWrite, CacheWriteInterceptor, "write", policy, options);
}

/**
 * @since 9.7.0
 * @decorator
 * @function
 * @name CacheDrop
 *
 * @description
 * Evict entries after a method runs.
 *
 * The key form is the precise one and the reason it exists: a `remove(id)` cannot repeat the tags
 * of the entry it invalidates, because it never received the entity. It can compute the same key
 * the read computed, from the same argument.
 *
 * @param policy policy name declared in `@CachingConfiguration`
 * @param options `key`, `tags`, `allEntries`, `before`
 *
 * @example
 * \@CacheDrop("user", {key: ([id]) => id})
 * async remove(id: string): Promise<void> { return this.repo.remove(id); }
 *
 * \@CacheDrop("user", {allEntries: true})
 * async importAll(rows: User[]): Promise<void> { ... }
 */
export function CacheDrop(policy: string, options: CacheDropOptions = {}): MethodDecorator {
  if (options.allEntries !== true && options.key === undefined && options.tags === undefined) {
    throw new Error(
      `@CacheDrop("${policy}") needs one of key, tags or allEntries - ` +
      "an implicit flush of the whole policy is not offered"
    );
  }
  return define(CacheDrop, CacheDropInterceptor, "drop", policy, options);
}

/**
 * @since 9.7.0
 * @function
 * @name define
 *
 * @description
 * Turn one decorator into a DI method interceptor, with the guards the executor's semantics force.
 *
 * @param decorator the public decorator, used as the registration key
 * @param InterceptorClass the interceptor to run
 * @param kind read, write or drop
 * @param policy the policy name
 * @param options the decorator options
 */
function define(
  decorator: Function,
  InterceptorClass: Function,
  kind: string,
  policy: string,
  options: object
): MethodDecorator {
  if (typeof policy !== "string" || policy === "") {
    throw new Error(`@${decorator.name}: a policy name is required`);
  }
  return (target: any, propertyKey: string | symbol, descriptor: PropertyDescriptor): void => {
    verifyMethod(target, propertyKey, descriptor, decorator);
    const existing = getMetadata(OPERATION, target, propertyKey);
    if (existing !== undefined) {
      throw new Error(
        `@${decorator.name} cannot be combined with @${existing} on ${target.constructor.name}#${String(propertyKey)} - ` +
        "one caching operation per method"
      );
    }
    const operation: CacheOperation = {
      ...(options as any),
      policy,
      method: `${target.constructor.name}#${String(propertyKey)}`
    };
    defineMetadata(OPERATION, decorator.name, target, propertyKey);
    const decorate = createMethodInterceptor(decorator, InterceptorClass as any, operation);
    decorate(target, propertyKey, descriptor);
  };
}

/**
 * Refuse the targets the executor cannot serve
 */
function verifyMethod(
  target: any,
  propertyKey: string | symbol,
  descriptor: PropertyDescriptor,
  decorator: Function
): void {
  const owner = `${target.constructor.name}#${String(propertyKey)}`;
  if (descriptor === undefined || typeof descriptor.value !== "function") {
    throw new Error(
      `@${decorator.name} on ${owner} is not a method - a getter, a setter and a field cannot be intercepted`
    );
  }
  const isAsync = descriptor.value.constructor.name === "AsyncFunction" ||
    Reflect.getMetadata("design:returntype", target, propertyKey) === Promise;
  if (!isAsync) {
    throw new Error(
      `@${decorator.name} on ${owner} needs a Promise-returning method - ` +
      "a synchronous method would return a Promise where the declaration says otherwise"
    );
  }
}
