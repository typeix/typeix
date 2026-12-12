import {CacheStore, TagScope} from "./types";

interface MemoryEntry {
  payload: Buffer;
  expiresAt: number;
}

/**
 * @since 9.7.0
 * @class
 * @name MemoryCacheStore
 *
 * @description
 * A `CacheStore` holding everything in this process.
 *
 * It exists for two reasons and both matter: the suite runs without a Redis server, and an
 * application without Redis still gets a working cache with the same semantics - tag sets,
 * generations, ttl - so switching a store never changes behaviour, only lifetime.
 *
 * The clock is injectable because ttl is otherwise untestable without sleeping.
 */
export class MemoryCacheStore implements CacheStore {
  readonly kind = "memory";
  private _entries: Map<string, MemoryEntry> = new Map();
  private _tags: Map<string, Set<string>> = new Map();
  private _keyTags: Map<string, Set<string>> = new Map();
  private _versions: Map<string, number> = new Map();

  constructor(private readonly now: () => number = () => Date.now()) {
  }

  /**
   * The set name of one tag in one generation
   */
  private static scope(tag: string, generation?: TagScope): string {
    return generation === undefined ? tag : `${generation.policy}:v${generation.version}:${tag}`;
  }


  async get(key: string): Promise<Buffer | undefined> {
    const entry = this._entries.get(key);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.expiresAt <= this.now()) {
      this._entries.delete(key);
      return undefined;
    }
    return entry.payload;
  }

  async set(key: string, payload: Buffer, ttlMs: number): Promise<void> {
    this._entries.set(key, {payload, expiresAt: this.now() + Math.max(1, ttlMs)});
  }

  async del(keys: string[]): Promise<number> {
    let removed = 0;
    for (const key of keys) {
      if (this._entries.delete(key)) {
        removed++;
      }
    }
    return removed;
  }

  async addTag(key: string, tags: string[], generation?: TagScope): Promise<void> {
    if (tags.length === 0) {
      return;
    }
    const own = this._keyTags.get(key) ?? new Set<string>();
    for (const tag of tags) {
      const scoped = MemoryCacheStore.scope(tag, generation);
      const members = this._tags.get(scoped) ?? new Set<string>();
      members.add(key);
      this._tags.set(scoped, members);
      own.add(scoped);
    }
    this._keyTags.set(key, own);
  }

  async tagsOfKey(key: string): Promise<string[]> {
    return [...(this._keyTags.get(key) ?? [])];
  }

  async keysOfTag(tag: string, generation?: TagScope): Promise<string[]> {
    return [...(this._tags.get(MemoryCacheStore.scope(tag, generation)) ?? [])];
  }

  /**
   * Forget a tag together with the entries it indexes
   *
   * Deleting the members is what keeps this store interchangeable with `RedisCacheStore`, which
   * removes them in the same operation. The hub deletes entries before it calls this, so on the
   * request path the members are already gone and the loop is a no-op.
   */
  async forgetTag(tag: string, generation?: TagScope): Promise<void> {
    const scoped = MemoryCacheStore.scope(tag, generation);
    const members = this._tags.get(scoped);
    if (members === undefined) {
      return;
    }
    for (const key of members) {
      this._entries.delete(key);
      this._keyTags.get(key)?.delete(scoped);
    }
    this._tags.delete(scoped);
  }

  async untag(key: string): Promise<void> {
    const tags = this._keyTags.get(key);
    if (tags === undefined) {
      return;
    }
    for (const tag of tags) {
      const members = this._tags.get(tag);
      if (members !== undefined) {
        members.delete(key);
        if (members.size === 0) {
          this._tags.delete(tag);
        }
      }
    }
    this._keyTags.delete(key);
  }

  async version(name: string): Promise<number> {
    return this._versions.get(name) ?? 0;
  }

  async bumpVersion(name: string): Promise<number> {
    const next = (this._versions.get(name) ?? 0) + 1;
    this._versions.set(name, next);
    return next;
  }

  /**
   * Drop everything, which only a test wants
   */
  clear(): void {
    this._entries.clear();
    this._tags.clear();
    this._keyTags.clear();
    this._versions.clear();
  }

  /** number of live entries, for assertions */
  size(): number {
    let live = 0;
    for (const entry of this._entries.values()) {
      if (entry.expiresAt > this.now()) {
        live++;
      }
    }
    return live;
  }
}
