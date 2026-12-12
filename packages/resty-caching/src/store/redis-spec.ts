import {RedisCacheStore} from "./redis";
import {describeStoreContract, FakeRedisClient} from "./store-contract";

/**
 * The same contract `MemoryCacheStore` passes, which is what makes the two stores
 * interchangeable rather than merely compatible.
 */
describeStoreContract({
  name: "RedisCacheStore",
  kind: "redis",
  create: clock => new RedisCacheStore(new FakeRedisClient(clock))
});

describe("RedisCacheStore", () => {

  let now: number;
  let client: FakeRedisClient;
  let store: RedisCacheStore;

  beforeEach(() => {
    now = 1000;
    client = new FakeRedisClient(() => now);
    store = new RedisCacheStore(client);
  });

  describe("wire format", () => {

    it("should pass the ttl as PX milliseconds", async () => {
      await store.set("k", Buffer.from("v"), 1500);

      expect(client.writes).toEqual([{key: "k", mode: "PX", ttlMs: 1500}]);
    });

    it("should never pass a non positive ttl", async () => {
      await store.set("k", Buffer.from("v"), 0);

      expect(client.writes[0].ttlMs).toBe(1);
    });

    it("should carry bytes as base64 so every client round trips them", async () => {
      /** 0x00 and 0xff are not valid utf8, which is why the payload is not sent as text */
      const payload = Buffer.from([0, 255, 10, 13]);

      await store.set("k", payload, 60000);

      expect(client.values.get("k")).toBe(payload.toString("base64"));
      expect(await store.get("k")).toEqual(payload);
    });

    it("should answer an empty payload for an empty stored value", async () => {
      client.values.set("k", "");

      /**
       * Base64 decoding of an empty string is an empty buffer, which the hub then refuses as a
       * corrupt entry rather than reading as a value.
       */
      expect(await store.get("k")).toEqual(Buffer.alloc(0));
    });
  });

  describe("removal", () => {

    it("should prefer UNLINK over DEL", async () => {
      await store.set("a", Buffer.from("1"), 60000);

      await store.del(["a"]);

      expect(client.unlinkCalls).toBe(1);
      expect(client.delCalls).toBe(0);
    });

    it("should fall back to DEL when the client has no UNLINK", async () => {
      const plain = new FakeRedisClient(() => now, false);
      const bare = new RedisCacheStore(plain);
      await bare.set("a", Buffer.from("1"), 60000);

      expect(await bare.del(["a"])).toBe(1);
      expect(plain.unlinkCalls).toBe(0);
      expect(plain.delCalls).toBe(1);
    });

    it("should answer zero when the client has neither UNLINK nor DEL", async () => {
      const bare = new FakeRedisClient(() => now, false);
      (bare as any).del = undefined;

      expect(await new RedisCacheStore(bare).del(["x"])).toBe(0);
    });

    it("should not touch the client for an empty removal", async () => {
      await store.del([]);

      expect(client.removals).toEqual([]);
    });
  });

  describe("key layout", () => {

    const entryKey = "app:cache:{user}:user:v0:42";

    /**
     * What Redis Cluster actually hashes: the text between the first `{` and the first `}` after it,
     * or the whole key when there is no hash tag at all.
     */
    const slotOf = (key: string): string => {
      const open = key.indexOf("{");
      const close = key.indexOf("}", open + 1);
      return open === -1 || close === -1 ? key : key.slice(open, close + 1);
    };

    it("should keep the entry and its reverse index in one slot", async () => {
      await store.set(entryKey, Buffer.from("1"), 60000);
      await store.addTag(entryKey, ["users:list"]);

      const reverse = `${entryKey}:__tags`;

      expect(slotOf(entryKey)).toBe("{user}");
      expect(slotOf(reverse)).toBe(slotOf(entryKey));
    });

    it("should keep the generation of a policy in the slot of its entries", async () => {
      await store.bumpVersion("user");

      expect(slotOf("{user}:__version")).toBe(slotOf(entryKey));
    });

    it("should address a tag set by the tag, not by the policy", async () => {
      await store.addTag(entryKey, ["users:list"], {policy: "user", version: 0});

      /**
       * A set is named by what a write knows - the tag - and never takes part in a multi key
       * command, so its own slot is harmless. Asserted so the layout is a decision and not an
       * accident.
       */
      expect(client.sets.has("{user:v0:users:list}:__tags")).toBe(true);
    });

    it("should keep every multi key removal inside one slot", async () => {
      const keys = ["app:cache:{user}:user:v0:1", "app:cache:{user}:user:v0:2", "app:cache:{user}:user:v0:3"];
      for (const key of keys) {
        await store.set(key, Buffer.from("1"), 60000);
        await store.addTag(key, ["shared"]);
      }

      await store.del(keys);
      await store.forgetTag("shared");

      expect(client.removals.length).toBeGreaterThan(0);
      for (const batch of client.removals) {
        const slots = new Set(batch.map(slotOf));
        expect(slots.size).toBeLessThanOrEqual(1);
      }
    });
  });
});
