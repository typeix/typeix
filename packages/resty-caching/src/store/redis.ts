import {CacheStore, TagScope} from "./types";

/**
 * @since 9.7.0
 * @interface
 * @name RedisClientLike
 *
 * @description
 * The subset of a Redis client this store uses - `ioredis`, the official `redis` v5 client, or a
 * test double all satisfy it without an adapter class.
 *
 * Binary safety is achieved by base64: a `Buffer` round-trips through every client and every
 * cluster proxy unchanged, while `getBuffer`/`set` with raw bytes exists in some clients and not
 * others.
 */
export interface RedisClientLike {
  get(key: string): Promise<string | null>;
  /** `set(key, value, "PX", ms)` - the ttl is always passed as milliseconds */
  set(key: string, value: string, mode: "PX", ttlMs: number): Promise<any>;
  /** `UNLINK` when the client supports it, `DEL` otherwise */
  unlink?(keys: string[]): Promise<number>;
  del?(keys: string[]): Promise<number>;
  sadd(key: string, members: string[]): Promise<number>;
  smembers(key: string): Promise<string[]>;
  srem(key: string, members: string[]): Promise<number>;
  incr(key: string): Promise<number>;
}

/**
 * @since 9.7.0
 * @class
 * @name RedisCacheStore
 *
 * @description
 * A `CacheStore` on Redis, shaped for a cluster.
 *
 * Three decisions live here rather than in the hub, because they are transport facts:
 *
 * - **Every key carries a hash tag** (`{<policy>}`), so `SMEMBERS` + `UNLINK` of one tag set and
 *   the `INCR` of a generation touch a single slot. Without it a cluster answers `CROSSSLOT` and
 *   only in production.
 * - **`UNLINK`, never `DEL`**, for removal: freeing a large value runs on a background thread
 *   instead of blocking the server that is serving every other request.
 * - **Generations instead of enumeration.** Dropping a policy is one `INCR`; the old keys are
 *   unreachable and age out by ttl, so no `KEYS`/`SCAN` ever runs on a request path.
 */
export class RedisCacheStore implements CacheStore {
  readonly kind = "redis";

  constructor(private readonly client: RedisClientLike) {
  }

  /**
   * A tag set belongs to the generation that wrote it, so a policy flush makes the whole previous
   * generation unreachable instead of leaving its members behind.
   */
  private static scope(tag: string, generation?: TagScope): string {
    return generation === undefined ? tag : `${generation.policy}:v${generation.version}:${tag}`;
  }


  async get(key: string): Promise<Buffer | undefined> {
    const raw = await this.client.get(key);
    if (raw === null || raw === undefined) {
      return undefined;
    }
    return Buffer.from(raw, "base64");
  }

  async set(key: string, payload: Buffer, ttlMs: number): Promise<void> {
    await this.client.set(key, payload.toString("base64"), "PX", Math.max(1, ttlMs));
  }

  async del(keys: string[]): Promise<number> {
    if (keys.length === 0) {
      return 0;
    }
    return this.remove(keys);
  }

  async addTag(key: string, tags: string[], generation?: TagScope): Promise<void> {
    const scoped = tags.map(tag => RedisCacheStore.scope(tag, generation));
    for (const tag of scoped) {
      await this.client.sadd(this.tagKey(tag), [key]);
    }
    if (scoped.length > 0) {
      await this.client.sadd(this.reverseKey(key), scoped);
    }
  }

  async tagsOfKey(key: string): Promise<string[]> {
    return await this.client.smembers(this.reverseKey(key));
  }

  async keysOfTag(tag: string, generation?: TagScope): Promise<string[]> {
    return await this.client.smembers(this.tagKey(RedisCacheStore.scope(tag, generation)));
  }

  async forgetTag(tag: string, generation?: TagScope): Promise<void> {
    const members = await this.keysOfTag(tag, generation);
    if (members.length > 0) {
      await this.remove(members);
    }
    await this.remove([this.tagKey(RedisCacheStore.scope(tag, generation))]);
  }

  async untag(key: string): Promise<void> {
    const tags = await this.tagsOfKey(key);
    for (const tag of tags) {
      await this.client.srem(this.tagKey(tag), [key]);
    }
    await this.remove([this.reverseKey(key)]);
  }

  async version(name: string): Promise<number> {
    return Number(await this.client.get(this.versionKey(name)) ?? 0);
  }

  async bumpVersion(name: string): Promise<number> {
    return await this.client.incr(this.versionKey(name));
  }

  /**
   * Remove keys with `UNLINK` where it exists
   */
  private async remove(keys: string[]): Promise<number> {
    if (typeof this.client.unlink === "function") {
      return await this.client.unlink(keys);
    }
    return this.client.del === undefined ? 0 : await this.client.del(keys);
  }

  /**
   * The tag set of one tag. The hash tag keeps the set and its members in one slot.
   */
  private tagKey(tag: string): string {
    return `{${tag}}:__tags`;
  }

  /**
   * The tags of one key, in the same slot as the key itself
   */
  private reverseKey(key: string): string {
    return `${key}:__tags`;
  }

  private versionKey(name: string): string {
    return `{${name}}:__version`;
  }
}
