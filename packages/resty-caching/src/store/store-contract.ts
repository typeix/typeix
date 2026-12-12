import {CacheStore, TagScope} from "./types";

/**
 * @module store-contract
 *
 * One contract suite every `CacheStore` has to pass.
 *
 * The README promises that `MemoryCacheStore` and `RedisCacheStore` "behave identically - switching
 * a store changes the lifetime, not the semantics". A promise like that is only worth anything if
 * something runs the same assertions against both, so the suite lives here once and both spec files
 * invoke it.
 */

/**
 * A Redis client double that models `PX` expiry, so a ttl is observable without a server.
 *
 * It records the mode and the ttl of every `set`, which is how the suite proves the store always
 * passes milliseconds rather than seconds.
 */
export class FakeRedisClient {
  readonly values: Map<string, string> = new Map();
  readonly sets: Map<string, Set<string>> = new Map();
  readonly expiry: Map<string, number> = new Map();
  readonly writes: Array<{key: string; mode: string; ttlMs: number}> = [];
  /** every multi key removal, as the store issued it, so a cluster slot can be checked */
  readonly removals: string[][] = [];
  unlinkCalls = 0;
  delCalls = 0;
  withUnlink = true;

  constructor(private readonly now: () => number = () => Date.now(), withUnlink = true) {
    this.withUnlink = withUnlink;
    if (!withUnlink) {
      /** a prototype method cannot be deleted from an instance, so it is shadowed */
      (this as any).unlink = undefined;
    }
  }

  async get(key: string): Promise<string | null> {
    const expiresAt = this.expiry.get(key);
    if (expiresAt !== undefined && expiresAt <= this.now()) {
      this.values.delete(key);
      this.expiry.delete(key);
      return null;
    }
    return this.values.get(key) ?? null;
  }

  async set(key: string, value: string, mode: string, ttlMs: number): Promise<any> {
    this.writes.push({key, mode, ttlMs});
    this.values.set(key, value);
    this.expiry.set(key, this.now() + Math.max(1, ttlMs));
    return "OK";
  }

  async unlink(keys: string[]): Promise<number> {
    this.unlinkCalls++;
    return this.remove(keys);
  }

  async del(keys: string[]): Promise<number> {
    this.delCalls++;
    return this.remove(keys);
  }

  async sadd(key: string, members: string[]): Promise<number> {
    const set = this.sets.get(key) ?? new Set<string>();
    const before = set.size;
    for (const member of members) {
      set.add(member);
    }
    this.sets.set(key, set);
    return set.size - before;
  }

  async smembers(key: string): Promise<string[]> {
    return [...(this.sets.get(key) ?? [])];
  }

  async srem(key: string, members: string[]): Promise<number> {
    const set = this.sets.get(key);
    if (set === undefined) {
      return 0;
    }
    let removed = 0;
    for (const member of members) {
      if (set.delete(member)) {
        removed++;
      }
    }
    return removed;
  }

  async incr(key: string): Promise<number> {
    const next = Number(this.values.get(key) ?? 0) + 1;
    this.values.set(key, String(next));
    return next;
  }

  private remove(keys: string[]): number {
    this.removals.push([...keys]);
    let removed = 0;
    for (const key of keys) {
      if (this.values.delete(key)) {
        removed++;
      }
      this.expiry.delete(key);
      this.sets.delete(key);
    }
    return removed;
  }
}

/**
 * The operations a store offers, narrowed to what the contract can assert without a clock of its own
 */
export interface StoreContract {
  name: string;
  kind: string;
  /** build the store over a clock the contract controls, so a ttl is observable without sleeping */
  create: (clock: () => number) => CacheStore;
}

/**
 * Run the shared suite against one store
 *
 * @param contract the store under test and how to build it
 */
export function describeStoreContract(contract: StoreContract): void {

  describe(`${contract.name} store contract`, () => {

    let now: number;
    let store: CacheStore;

    beforeEach(() => {
      now = 1000;
      store = contract.create(() => now);
    });

    const advance = (milliseconds: number): void => {
      now += milliseconds;
    };

    it(`should report its kind as ${contract.kind}`, () => {
      expect(store.kind).toBe(contract.kind);
    });

    describe("get and set", () => {

      it("should answer undefined for a missing key", async () => {
        expect(await store.get("missing")).toBeUndefined();
      });

      it("should round trip arbitrary bytes", async () => {
        const payload = Buffer.from([0, 1, 2, 127, 128, 254, 255]);
        await store.set("k", payload, 60000);

        expect(await store.get("k")).toEqual(payload);
      });

      it("should round trip an empty payload", async () => {
        await store.set("k", Buffer.alloc(0), 60000);

        expect(await store.get("k")).toEqual(Buffer.alloc(0));
      });

      it("should overwrite an existing key", async () => {
        await store.set("k", Buffer.from("first"), 60000);
        await store.set("k", Buffer.from("second"), 60000);

        expect(await store.get("k")).toEqual(Buffer.from("second"));
      });

      it("should keep two keys apart", async () => {
        await store.set("a", Buffer.from("1"), 60000);
        await store.set("b", Buffer.from("2"), 60000);

        expect(await store.get("a")).toEqual(Buffer.from("1"));
        expect(await store.get("b")).toEqual(Buffer.from("2"));
      });
    });

    describe("ttl", () => {

      it("should serve the payload before the ttl elapses", async () => {
        await store.set("k", Buffer.from("v"), 1000);
        advance(999);

        expect(await store.get("k")).toEqual(Buffer.from("v"));
      });

      it("should forget the payload once the ttl elapses", async () => {
        await store.set("k", Buffer.from("v"), 1000);
        advance(1001);

        expect(await store.get("k")).toBeUndefined();
      });

      it("should never store a non positive ttl as already expired", async () => {
        await store.set("k", Buffer.from("v"), 0);

        expect(await store.get("k")).toEqual(Buffer.from("v"));
      });
    });

    describe("del", () => {

      it("should remove the keys and report how many", async () => {
        await store.set("a", Buffer.from("1"), 60000);
        await store.set("b", Buffer.from("2"), 60000);

        expect(await store.del(["a", "b"])).toBe(2);
        expect(await store.get("a")).toBeUndefined();
        expect(await store.get("b")).toBeUndefined();
      });

      it("should report zero for a missing key", async () => {
        expect(await store.del(["missing"])).toBe(0);
      });

      it("should report zero for an empty list", async () => {
        expect(await store.del([])).toBe(0);
      });

      it("should count only the keys it removed", async () => {
        await store.set("a", Buffer.from("1"), 60000);

        expect(await store.del(["a", "missing"])).toBe(1);
      });

      it("should leave the tag index alone until untag runs", async () => {
        await store.set("k", Buffer.from("v"), 60000);
        await store.addTag("k", ["tag"]);

        await store.del(["k"]);

        /**
         * `del` removes entries, not indexes. The hub evicts a key and then untags it, in that order,
         * and both stores share that contract - which is why a dropped key never leaves a member
         * behind for a later `keysOfTag`.
         */
        expect(await store.keysOfTag("tag")).toEqual(["k"]);
        await store.untag("k");
        expect(await store.keysOfTag("tag")).toEqual([]);
      });
    });

    describe("tags", () => {

      it("should index a key under every tag", async () => {
        await store.set("k", Buffer.from("v"), 60000);

        await store.addTag("k", ["one", "two"]);

        expect(await store.keysOfTag("one")).toEqual(["k"]);
        expect(await store.keysOfTag("two")).toEqual(["k"]);
      });

      it("should list every tag of a key", async () => {
        await store.addTag("k", ["one", "two"]);

        expect((await store.tagsOfKey("k")).sort()).toEqual(["one", "two"]);
      });

      it("should answer an empty list for an unknown key", async () => {
        expect(await store.tagsOfKey("missing")).toEqual([]);
      });

      it("should answer an empty list for an unknown tag", async () => {
        expect(await store.keysOfTag("missing")).toEqual([]);
      });

      it("should treat an empty tag list as a no op", async () => {
        await store.addTag("k", []);

        expect(await store.tagsOfKey("k")).toEqual([]);
      });

      it("should keep two keys of one tag apart", async () => {
        await store.addTag("a", ["shared"]);
        await store.addTag("b", ["shared"]);

        expect((await store.keysOfTag("shared")).sort()).toEqual(["a", "b"]);
      });

      it("should keep two tags of one key apart", async () => {
        await store.addTag("k", ["one"]);
        await store.addTag("k", ["two"]);

        expect(await store.keysOfTag("one")).toEqual(["k"]);
        expect(await store.keysOfTag("two")).toEqual(["k"]);
      });

      it("should scope a tag set by generation", async () => {
        const scope: TagScope = {policy: "user", version: 3};
        await store.addTag("k", ["tag"], scope);

        expect(await store.keysOfTag("tag", scope)).toEqual(["k"]);
        expect(await store.keysOfTag("tag", {policy: "user", version: 4})).toEqual([]);
      });

      it("should keep the generations of two policies apart", async () => {
        await store.addTag("k", ["tag"], {policy: "user", version: 1});

        expect(await store.keysOfTag("tag", {policy: "feed", version: 1})).toEqual([]);
        expect(await store.keysOfTag("tag", {policy: "user", version: 1})).toEqual(["k"]);
      });
    });

    describe("forgetTag", () => {

      it("should drop the set together with its members", async () => {
        await store.set("a", Buffer.from("1"), 60000);
        await store.set("b", Buffer.from("2"), 60000);
        await store.addTag("a", ["tag"]);
        await store.addTag("b", ["tag"]);

        await store.forgetTag("tag");

        /** the parity the README promises: forgetting a tag evicts what it indexed, in both stores */
        expect(await store.keysOfTag("tag")).toEqual([]);
        expect(await store.get("a")).toBeUndefined();
        expect(await store.get("b")).toBeUndefined();
      });

      it("should leave the entries of another generation alone", async () => {
        const current: TagScope = {policy: "user", version: 2};
        await store.set("a", Buffer.from("1"), 60000);
        await store.addTag("a", ["tag"], current);

        await store.forgetTag("tag", {policy: "user", version: 1});

        expect(await store.get("a")).toEqual(Buffer.from("1"));
        expect(await store.keysOfTag("tag", current)).toEqual(["a"]);
      });

      it("should be a no op for a tag that has no members", async () => {
        await expect(store.forgetTag("missing")).resolves.toBeUndefined();
      });

      it("should not forget another tag", async () => {
        await store.set("a", Buffer.from("1"), 60000);
        await store.addTag("a", ["kept", "dropped"]);

        await store.forgetTag("dropped");

        /**
         * The other set survives, and with it the member the entry no longer has. Both stores share
         * that: `forgetTag` cleans the scope it was given, and the hub untags every member before it
         * calls this, so a stale member is never read back as a value.
         */
        expect(await store.keysOfTag("kept")).toEqual(["a"]);
        expect(await store.get("a")).toBeUndefined();
      });
    });

    describe("untag", () => {

      it("should remove the key from the set and drop the reverse index", async () => {
        await store.addTag("k", ["one", "two"]);

        await store.untag("k");

        expect(await store.keysOfTag("one")).toEqual([]);
        expect(await store.keysOfTag("two")).toEqual([]);
        expect(await store.tagsOfKey("k")).toEqual([]);
      });

      it("should leave the entry alone", async () => {
        await store.set("k", Buffer.from("v"), 60000);
        await store.addTag("k", ["tag"]);

        await store.untag("k");

        expect(await store.get("k")).toEqual(Buffer.from("v"));
      });

      it("should leave the other members of the set alone", async () => {
        await store.addTag("a", ["shared"]);
        await store.addTag("b", ["shared"]);

        await store.untag("a");

        expect(await store.keysOfTag("shared")).toEqual(["b"]);
      });

      it("should be a no op for an unknown key", async () => {
        await expect(store.untag("missing")).resolves.toBeUndefined();
      });
    });

    describe("generations", () => {

      it("should start a policy at zero", async () => {
        expect(await store.version("user")).toBe(0);
      });

      it("should increment and read a generation back", async () => {
        expect(await store.bumpVersion("user")).toBe(1);
        expect(await store.version("user")).toBe(1);
        expect(await store.bumpVersion("user")).toBe(2);
        expect(await store.version("user")).toBe(2);
      });

      it("should keep the generations of two policies apart", async () => {
        await store.bumpVersion("user");

        expect(await store.version("feed")).toBe(0);
        expect(await store.version("user")).toBe(1);
      });
    });
  });
}
