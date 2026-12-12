/**
 * @since 9.7.0
 * @interface
 * @name CacheStore
 *
 * @description
 * The seam between the hub and a real backend.
 *
 * Deliberately not the shape of a Redis client: `resty-kafka` learned that a transport-specific
 * interface leaks into every test double, and a custom backend has to be writable without
 * importing `ioredis`. Values cross this boundary already serialised as `Buffer`.
 *
 * Tag maintenance is part of the contract, not a helper on top:
 *
 * - `addTag` writes the entry into each tag set **and** remembers the reverse direction, so a key
 *   drop can clean up after itself;
 * - `untag` removes that reverse index after a value is gone, which is what keeps a tag set from
 *   growing with dead members;
 * - `forgetTag` drops a whole set at once.
 */
export interface TagScope {
  policy: string;
  version: number;
}

export interface CacheStore {
  /** identifies the backend in diagnostics */
  readonly kind: string;

  /** read one entry, `undefined` when absent or expired */
  get(key: string): Promise<Buffer | undefined>;

  /** write one entry with a ttl in milliseconds */
  set(key: string, payload: Buffer, ttlMs: number): Promise<void>;

  /** remove entries, answering how many existed */
  del(keys: string[]): Promise<number>;

  /**
   * Associate a key with tags, both directions.
   *
   * The generation is part of the set name: dropping a policy bumps it, so the previous
   * generation's sets become unreachable instead of accumulating dead members forever.
   */
  addTag(key: string, tags: string[], generation?: TagScope): Promise<void>;

  /** tags recorded for a key */
  tagsOfKey(key: string): Promise<string[]>;

  /** keys recorded under a tag, of one generation */
  keysOfTag(tag: string, generation?: TagScope): Promise<string[]>;

  /** drop a tag set of one generation */
  forgetTag(tag: string, generation?: TagScope): Promise<void>;

  /** remove the reverse index of a key, called after the key itself is gone */
  untag(key: string): Promise<void>;

  /** current generation of a policy, `0` when it was never dropped */
  version(name: string): Promise<number>;

  /** move a policy to the next generation, O(1) */
  bumpVersion(name: string): Promise<number>;
}
