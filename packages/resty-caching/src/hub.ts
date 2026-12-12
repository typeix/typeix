import {
  CacheKeyFn,
  CachePolicy,
  CacheReadOptions,
  CacheReadResult,
  CacheStats,
  CacheStoreDefinition,
  CachingConfig,
  CacheTagFn,
  CacheWriteOptions
} from "./interfaces";
import {CacheStore} from "./store/types";
import {MemoryCacheStore} from "./store/memory";
import {buildKey, encodeArguments, encodeIdentity, KeyContext, resolveNamespace, ttlOf} from "./keys";
import {decodeValue, encodeValue} from "./envelope";

interface ResolvedPolicy extends CachePolicy {
  name: string;
  /** the opened store, next to the declared `store` name in `CachePolicy` */
  target: CacheStore;
}

interface ReadOptionsLike {
  key?: (args: any[]) => any;
  tags?: CacheTagFn | string[];
}

/**
 * Sentinel telling a single-flight waiter that its budget ran out.
 *
 * A sentinel rather than a rejection: the flight is somebody else's promise, and rejecting it here
 * would surface as an unhandled rejection on the owner's side.
 */
const TIMED_OUT = Symbol("cache single flight timed out");

/**
 * @since 9.7.0
 * @class
 * @name CacheHub
 *
 * @description
 * The one object the decorators talk to, published as a shared provider.
 *
 * It holds every piece of state that must outlive a request:
 *
 * - the resolved policies and their stores;
 * - the single-flight map, so two concurrent calls for one key run the method once;
 * - the generation cache, so `allEntries` costs an `INCR` and a read does not pay an extra round
 *   trip for it;
 * - the counters.
 *
 * The state cannot live on the interceptor. resty builds a controller instance per request, and
 * the interceptor with it, so a map on the interceptor would start empty on every request and
 * nothing would ever be served from the cache.
 */
export class CacheHub {
  private _policies: Map<string, ResolvedPolicy> = new Map();
  private _stores: Map<string, CacheStore> = new Map();
  private _inflight: Map<string, Promise<any>> = new Map();
  private _versions: Map<string, {value: number; at: number}> = new Map();
  private _stats: CacheStats = {hits: 0, misses: 0, writes: 0, drops: 0, errors: 0};
  private readonly namespace: string;

  constructor(
    private readonly config: CachingConfig = {},
    stores: Map<string, CacheStore> = new Map(),
    private readonly clock: () => number = () => Date.now(),
    private readonly random: () => number = Math.random
  ) {
    this.namespace = resolveNamespace(config.namespace);
    for (const [name, store] of stores) {
      this._stores.set(name, store);
    }
  }

  /**
   * Build a hub from a declaration, opening the stores it names.
   *
   * A `redis` entry without a ready `store` fails here with a message that says what to do: this
   * package deliberately does not depend on a client, so an application passes one it already owns.
   */
  static fromConfig(config: CachingConfig = {}): CacheHub {
    const stores: Map<string, CacheStore> = new Map();
    for (const [name, definition] of Object.entries(config.stores ?? {})) {
      stores.set(name, CacheHub.createStore(name, definition));
    }
    if (stores.size === 0) {
      stores.set("memory", new MemoryCacheStore());
    }
    return new CacheHub(config, stores);
  }

  private static createStore(name: string, definition: CacheStoreDefinition): CacheStore {
    if (definition.store !== undefined) {
      return definition.store;
    }
    if (definition.type === "redis") {
      throw new Error(
        `Cache store "${name}" is declared as redis without a client - ` +
        "this package does not open connections, pass {store: new RedisCacheStore(client)}"
      );
    }
    return new MemoryCacheStore();
  }

  /**
   * The effective policy of a decorator.
   *
   * An unknown name fails loudly: a typo in a decorator would otherwise fall back to defaults and
   * cache something with the wrong ttl, which reads as "the cache is ignoring my setting".
   */
  policyOf(name?: string): ResolvedPolicy {
    const key = name ?? "default";
    const cached = this._policies.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const declared = this.config.policies?.[key];
    if (name !== undefined && declared === undefined) {
      throw new Error(
        `Cache policy "${name}" is not declared in @CachingConfiguration.policies`
      );
    }
    const storeName = declared?.store ?? this.config.defaultStore ?? [...this._stores.keys()][0];
    const store = this._stores.get(storeName);
    if (store === undefined) {
      throw new Error(
        `Cache policy "${key}" names store "${storeName}", which is not declared - ` +
        `known stores: ${[...this._stores.keys()].join(", ")}`
      );
    }
    const resolved: ResolvedPolicy = {...(declared ?? {}), name: key, target: store};
    this._policies.set(key, resolved);
    return resolved;
  }

  /**
   * Read one entry
   */
  async read(
    policyName: string,
    options: CacheReadOptions,
    args: any[]
  ): Promise<CacheReadResult> {
    const policy = this.policyOf(policyName);
    const suffixes = this.suffixesOf(policy, options, args);
    if (suffixes.length === 0) {
      return {hit: false, value: null};
    }
    const store = policy.target;
    const key = await this.keyOf(policy, suffixes[0]);
    const payload = await this.guard(`read ${key}`, () => store.get(key), undefined);
    if (payload === undefined) {
      this._stats.misses++;
      return {hit: false, value: null};
    }
    try {
      const value = decodeValue(payload);
      this._stats.hits++;
      /**
       * A remembered `null` is a hit: the caller gets `null` and the source of truth is spared,
       * which is the whole point of negative caching.
       */
      return {hit: true, value, negative: value === null};
    } catch (error) {
      this._stats.errors++;
      if (this.config.failOpen === false) {
        throw error;
      }
      this._stats.misses++;
      return {hit: false, value: null};
    }
  }

  /**
   * Resolve one key through a single flight
   *
   * Two concurrent calls for the same key would otherwise both miss and both hit the database -
   * the exact load a cache exists to prevent. A caller that has waited `lockTimeout` for a flight it
   * does not control stops waiting and produces the value itself.
   */
  async remember(
    policyName: string,
    options: CacheReadOptions,
    args: any[],
    produce: () => any
  ): Promise<{value: any; cached: boolean}> {
    const policy = this.policyOf(policyName);
    const suffixes = this.suffixesOf(policy, options, args);
    if (suffixes.length === 0) {
      return {value: await produce(), cached: false};
    }
    const key = await this.keyOf(policy, suffixes[0]);
    const running = this._inflight.get(key);
    if (running !== undefined) {
      const waited = await this.awaitFlight(running);
      if (waited !== TIMED_OUT) {
        return {value: waited, cached: false};
      }
      /**
       * The flight outlived its budget, so this call produces the value itself rather than queueing
       * behind a producer that may never settle. The flight is left in the map for its owner to
       * clean up, and nothing is written twice.
       */
      this._stats.errors++;
      return {value: await produce(), cached: false};
    }
    const flight = (async () => {
      const value = await produce();
      /**
       * `undefined` is not cacheable: the executor treats it as "not computed" and would run the
       * method again, so storing it would be worse than useless. The value is still returned.
       */
      if (value !== undefined) {
        await this.writeValue(
          policy,
          key,
          value,
          options.ttl,
          options.jitter,
          options.negativeTtl,
          this.tagsOf(policy, options, args)
        );
      }
      return value;
    })();
    this._inflight.set(key, flight);
    try {
      return {value: await flight, cached: false};
    } finally {
      this._inflight.delete(key);
    }
  }

  /**
   * Wait for a running flight without waiting forever
   *
   * `lockTimeout` bounds how long a caller may queue behind a producer it does not control. Without
   * it one stalled store call would hold every later caller for that key for as long as the stall
   * lasts, which turns a slow dependency into a queue and then into an outage.
   *
   * A flight that has already settled still wins: the timer is a macrotask and a resolved promise is
   * a microtask, so a warm flight costs nothing.
   */
  private async awaitFlight(flight: Promise<any>): Promise<any> {
    const budget = Math.max(0, this.config.lockTimeout ?? 5000);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        flight,
        new Promise(resolve => {
          timer = setTimeout(() => resolve(TIMED_OUT), budget);
        })
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Write one entry, for `@CacheWrite`
   */
  async write(
    policyName: string,
    options: CacheWriteOptions,
    args: any[],
    value: any
  ): Promise<void> {
    const policy = this.policyOf(policyName);
    const suffixes = this.suffixesOf(policy, options, args);
    if (suffixes.length === 0) {
      return;
    }
    const key = await this.keyOf(policy, suffixes[0]);
    /**
     * `@CacheWrite` declares no `negativeTtl`, so a write path falls back to the policy. The
     * decorator option is a read path concern: it decides how long a miss is remembered.
     */
    await this.writeValue(
      policy,
      key,
      value,
      options.ttl,
      options.jitter,
      undefined,
      this.tagsOf(policy, options, args)
    );
  }

  /**
   * Drop by key, by tag, or the whole policy
   */
  async drop(
    policyName: string,
    options: {key?: CacheKeyFn; tags?: CacheTagFn | string[]; allEntries?: boolean},
    args: any[]
  ): Promise<void> {
    const policy = this.policyOf(policyName);
    const store = policy.target;
    if (options.allEntries === true) {
      await this.guard(`drop policy ${policyName}`, () => store.bumpVersion(policy.name), 0);
      this._versions.delete(policy.name);
      this._stats.drops++;
      return;
    }
    const keys = await this.keysOf(policy, options, args);
    for (const key of keys) {
      await this.guard(`drop ${key}`, async () => {
        await store.del([key]);
        await store.untag(key);
        return 0;
      }, 0);
    }
    const generation = {policy: policy.name, version: await this.versionOf(policy)};
    for (const tag of this.tagsOf(policy, options, args)) {
      await this.guard(`drop tag ${tag}`, async () => {
        const members = await store.keysOfTag(tag, generation);
        if (members.length > 0) {
          await store.del(members);
          for (const member of members) {
            await store.untag(member);
          }
        }
        await store.forgetTag(tag, generation);
        return 0;
      }, 0);
    }
    this._stats.drops++;
  }

  /**
   * The store opened for a name, which is what a test or a diagnostic needs
   */
  storeOf(name: string): CacheStore | undefined {
    return this._stores.get(name);
  }

  /**
   * Counters, a copy so a caller cannot write them
   */
  stats(): CacheStats {
    return {...this._stats};
  }

  /**
   * Write a value with ttl, jitter, tags and a negative marker
   *
   * A decorator option wins over the policy, so `@Cached("user", {negativeTtl: 5})` remembers a
   * `null` for five seconds even when the policy of `user` disables negative caching altogether.
   */
  private async writeValue(
    policy: ResolvedPolicy,
    key: string,
    value: any,
    ttl: number | undefined,
    jitter: number | undefined,
    negativeTtl: number | undefined,
    tags: string[]
  ): Promise<void> {
    const isNegative = value === null;
    const negativeSeconds = negativeTtl ?? policy.negativeTtl ?? 0;
    if (isNegative && negativeSeconds <= 0) {
      /** negative caching off: a null result is simply not stored */
      return;
    }
    const milliseconds = isNegative
      ? Math.max(1, negativeSeconds * 1000)
      : ttlOf(policy, ttl, jitter, this.random);
    await this.guard(`write ${key}`, async () => {
      const payload = encodeValue(value, this.config.compressOver ?? 4096);
      await policy.target.set(key, payload, milliseconds);
      if (tags.length > 0) {
        await policy.target.addTag(key, tags, {policy: policy.name, version: await this.versionOf(policy)});
      }
      this._stats.writes++;
    }, undefined);
  }

  /**
   * Every key a call addresses
   */
  private async keysOf(
    policy: ResolvedPolicy,
    options: ReadOptionsLike,
    args: any[]
  ): Promise<string[]> {
    const suffixes = this.suffixesOf(policy, options, args);
    return Promise.all(suffixes.map(suffix => this.keyOf(policy, suffix)));
  }

  private async keyOf(policy: ResolvedPolicy, suffix: string): Promise<string> {
    const context: KeyContext = {
      namespace: this.namespace,
      policy: policy.name,
      prefix: policy.prefix,
      version: await this.versionOf(policy),
      method: "",
      separator: ":",
      maxLength: this.config.maxKeyLength ?? 512
    };
    return buildKey(context, suffix);
  }

  /**
   * The suffixes a call addresses, `[]` when the key function asked to skip
   */
  private suffixesOf(
    policy: ResolvedPolicy,
    options: ReadOptionsLike,
    args: any[]
  ): string[] {
    if (options.key === undefined) {
      /**
       * The default is the arguments alone, not the method identity: a drop has to produce the
       * same key as the read it invalidates, and the two methods rarely share a signature.
       */
      return [encodeArguments(args)];
    }
    const produced = options.key(args);
    if (produced === undefined || produced === null) {
      return [];
    }
    const items: Array<string | number> = Array.isArray(produced) ? produced : [produced as any];
    return items.map(item => encodeIdentity(item));
  }

  private tagsOf(policy: ResolvedPolicy, options: ReadOptionsLike, args: any[]): string[] {
    if (options.tags === undefined) {
      return [];
    }
    const produced = typeof options.tags === "function" ? options.tags(args) : options.tags;
    if (!Array.isArray(produced)) {
      return [];
    }
    return produced
      .filter(tag => typeof tag === "string" && tag.length > 0)
      .map(tag => (policy.prefix === undefined ? tag : `${policy.prefix}:${tag}`));
  }

  /**
   * The generation of a policy, memoised for a few milliseconds
   *
   * Without the memo every read would pay an extra round trip; without the memo it is also a
   * correctness question, because a read and the drop that races it must agree on one generation.
   */
  private async versionOf(policy: ResolvedPolicy): Promise<number> {
    const memo = this._versions.get(policy.name);
    const now = this.clock();
    if (memo !== undefined && now - memo.at < 1000) {
      return memo.value;
    }
    const value = await this.guard(
      `version ${policy.name}`,
      () => policy.target.version(policy.name),
      0
    );
    this._versions.set(policy.name, {value, at: now});
    return value;
  }

  /**
   * Run a store operation under the failure policy
   *
   * `failOpen` (the default) answers the fallback and counts the error: a cache outage degrades
   * latency, never availability.
   */
  private async guard<T>(operation: string, run: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await run();
    } catch (error) {
      this._stats.errors++;
      if (this.config.failOpen === false) {
        const wrapped = new Error(`Cache ${operation} failed: ${(error as Error).message}`);
        throw wrapped;
      }
      return fallback;
    }
  }
}
