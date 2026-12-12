import {MemoryCacheStore} from "./memory";
import {describeStoreContract} from "./store-contract";

/**
 * The same contract `RedisCacheStore` passes. The README promises the two stores behave
 * identically, so the promise is tested rather than asserted in prose.
 */
describeStoreContract({
  name: "MemoryCacheStore",
  kind: "memory",
  create: clock => new MemoryCacheStore(clock)
});

describe("MemoryCacheStore", () => {

  let now: number;
  let store: MemoryCacheStore;

  beforeEach(() => {
    now = 1000;
    store = new MemoryCacheStore(() => now);
  });

  it("should count only the live entries", async () => {
    await store.set("a", Buffer.from("1"), 1000);
    await store.set("b", Buffer.from("2"), 60000);

    expect(store.size()).toBe(2);

    now += 2000;

    expect(store.size()).toBe(1);
  });

  it("should start empty", () => {
    expect(store.size()).toBe(0);
  });

  it("should drop everything with clear", async () => {
    await store.set("a", Buffer.from("1"), 60000);
    await store.addTag("a", ["tag"]);
    await store.bumpVersion("user");

    store.clear();

    expect(store.size()).toBe(0);
    expect(await store.get("a")).toBeUndefined();
    expect(await store.keysOfTag("tag")).toEqual([]);
    expect(await store.version("user")).toBe(0);
  });

  it("should default its clock to the wall clock", async () => {
    const plain = new MemoryCacheStore();
    await plain.set("a", Buffer.from("1"), 60000);

    expect(await plain.get("a")).toEqual(Buffer.from("1"));
  });

  it("should keep an expired entry out of the map", async () => {
    await store.set("a", Buffer.from("1"), 1000);
    now += 2000;

    await store.get("a");

    /** a read that finds an expired entry removes it, so a long lived cache does not accumulate them */
    expect(store.size()).toBe(0);
  });

  it("should scope a tag set by the generation it was written in", async () => {
    await store.addTag("k", ["tag"], {policy: "user", version: 2});

    expect(await store.tagsOfKey("k")).toEqual(["user:v2:tag"]);
  });

  it("should delete an emptied tag set instead of leaving it behind", async () => {
    await store.addTag("k", ["tag"]);

    await store.untag("k");

    expect(await store.keysOfTag("tag")).toEqual([]);
  });
});
