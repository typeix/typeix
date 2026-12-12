/**
 * @since 9.7.0
 * @module @typeix/resty-caching
 *
 * Public contracts of the caching package. Kept in one file because the decorators, the hub and
 * the stores all speak these types, and a reader needs them in front of them at once.
 */
import {CacheStore} from "./store/types";

/**
 * Turns the arguments of the decorated method into the key suffix.
 *
 * Returning `undefined` or `null` skips the operation: the method runs, nothing is cached, nothing
 * is evicted - that is how a conditional key is expressed.
 *
 * Returning an array addresses several entries, which only `@CacheDrop` and a batched read use.
 */
export type CacheKeyFn = (args: any[]) => string | number | null | undefined | Array<string | number>;

/**
 * Tags the entry belongs to.
 *
 * A tag is the only way to invalidate a set that the arguments cannot enumerate - every page of a
 * list, every view of a tenant - so it is written next to the value and dropped by set.
 */
export type CacheTagFn = (args: any[]) => string[];

/**
 * What a decorator needs to locate an entry.
 */
export interface CacheKeyOptions {
  /**
   * Key suffix. Defaults to the arguments encoded in order, prefixed by the method identity, which
   * is enough for a single-argument lookup and wrong the moment two methods share a policy.
   */
  key?: CacheKeyFn;
  /** Tags the entry belongs to. */
  tags?: CacheTagFn | string[];
}

/**
 * Options of `@Cached`.
 */
export interface CacheReadOptions extends CacheKeyOptions {
  /** seconds; overrides the policy */
  ttl?: number;
  /** seconds a `null` result is remembered; `0` disables negative caching */
  negativeTtl?: number;
  /** fraction of the ttl used as random spread, `0.2` = ±20% */
  jitter?: number;
}

/**
 * Options of `@CacheWrite`.
 */
export interface CacheWriteOptions extends CacheKeyOptions {
  /** seconds; overrides the policy */
  ttl?: number;
  /** fraction of the ttl used as random spread */
  jitter?: number;
  /** evict what was cached for this key when the method throws; default `true` */
  dropOnError?: boolean;
}

/**
 * Options of `@CacheDrop`.
 */
export interface CacheDropOptions extends CacheKeyOptions {
  /**
   * Evict every entry of the policy.
   *
   * Explicit on purpose: "no key and no tags" used to mean "flush the policy", which turned a
   * forgotten option into a cache wipe.
   */
  allEntries?: boolean;
  /** evict before the method runs instead of after; default `false` */
  before?: boolean;
}

/**
 * A named caching policy: what TTL, which store, how much jitter.
 */
export interface CachePolicy {
  /** store name from `CachingConfig.stores`; defaults to `defaultStore` */
  store?: string;
  /** seconds */
  ttl?: number;
  /** fraction of the ttl used as random spread */
  jitter?: number;
  /** seconds a `null` result is remembered */
  negativeTtl?: number;
  /** extra segment between the policy and the key, for a policy shared by several methods */
  prefix?: string;
}

/**
 * Where a store comes from.
 *
 * `store` is an escape hatch: an application that already owns a Redis client, a test double, or a
 * custom transport passes it here and the package never opens a connection of its own.
 */
export interface CacheStoreDefinition {
  type?: "memory" | "redis";
  url?: string;
  database?: number;
  cluster?: boolean;
  connectionTimeout?: number;
  /** a ready made store, takes precedence over `type` */
  store?: CacheStore;
}

/**
 * Declaration of the whole package, carried by `@CachingConfiguration` on the root module and
 * merged with the object passed to `applyCaching`.
 */
export interface CachingConfig {
  stores?: Record<string, CacheStoreDefinition>;
  policies?: Record<string, CachePolicy>;
  /** policy used by a decorator that names none */
  defaultStore?: string;
  /**
   * Prefix of every key. A function is read once per boot, so `() => process.env.APP_VERSION`
   * invalidates the whole cache on a deploy without deleting anything.
   */
  namespace?: string | (() => string);
  /**
   * Serve the uncached value when the store is unreachable.
   *
   * Default `true`: a cache that fails a request has become a new single point of failure.
   */
  failOpen?: boolean;
  /** milliseconds an in-process single flight waits before giving up; default 5000 */
  lockTimeout?: number;
  /** values larger than this are compressed, bytes; default 4096, `0` disables */
  compressOver?: number;
  /** keys longer than this are rejected, characters; default 512 */
  maxKeyLength?: number;
}

/**
 * What the hub answers for one read.
 */
export interface CacheReadResult<T = any> {
  hit: boolean;
  value: T | null;
  /** the entry was remembered from a `null` result, so a miss must not be retried immediately */
  negative?: boolean;
}

/**
 * Counters, per process.
 */
export interface CacheStats {
  hits: number;
  misses: number;
  writes: number;
  drops: number;
  /** operations that failed and were swallowed because `failOpen` is on, plus single-flight timeouts */
  errors: number;
}
