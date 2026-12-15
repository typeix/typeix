import {CacheHub} from "./hub";
import {MemoryCacheStore} from "./store/memory";
import {RedisCacheStore} from "./store/redis";

describe("hub", () => {

  function createHub(config: any = {}, stores?: Map<string, any>) {
    return new CacheHub(
      {policies: {user: {ttl: 60}}, ...config},
      stores ?? new Map([["memory", new MemoryCacheStore()]])
    );
  }

  it("should answer a miss, then a hit", async () => {
    const hub = createHub();
    expect((await hub.read("user", {}, ["42"])).hit).toBe(false);

    await hub.write("user", {}, ["42"], {id: "42"});

    const result = await hub.read("user", {}, ["42"]);
    expect(result.hit).toBe(true);
    expect(result.value).toEqual({id: "42"});
    expect(hub.stats()).toMatchObject({hits: 1, misses: 1, writes: 1});
  });

  it("should not store an undefined result", async () => {
    const hub = createHub();
    await expect(hub.write("user", {}, ["42"], undefined)).resolves.toBeUndefined();

    expect((await hub.read("user", {}, ["42"])).hit).toBe(false);
    expect(hub.stats().writes).toBe(0);
  });

  it("should skip the operation when the key function returns undefined", async () => {
    const hub = createHub();
    const result = await hub.read("user", {key: () => undefined}, ["42"]);

    expect(result.hit).toBe(false);
    expect(hub.stats().writes).toBe(0);
  });

  it("should store a negative entry with its own ttl", async () => {
    let clock = 1000;
    const hub = new CacheHub(
      {policies: {user: {ttl: 60, negativeTtl: 1}}},
      new Map([["memory", new MemoryCacheStore(() => clock)]]),
      () => clock
    );
    await hub.write("user", {}, ["42"], null);

    expect((await hub.read("user", {}, ["42"]))).toMatchObject({hit: true, value: null, negative: true});

    clock += 2000;
    expect((await hub.read("user", {}, ["42"])).hit).toBe(false);
  });

  it("should not store null when negative caching is off", async () => {
    const hub = createHub();
    await hub.write("user", {}, ["42"], null);

    expect((await hub.read("user", {}, ["42"])).hit).toBe(false);
  });

  it("should drop by tag", async () => {
    const hub = createHub();
    await hub.write("user", {tags: () => ["users:list"]}, ["page:1"], [1]);
    await hub.write("user", {tags: () => ["users:list"]}, ["page:2"], [2]);
    await hub.write("user", {}, ["42"], {id: "42"});

    await hub.drop("user", {tags: () => ["users:list"]}, []);

    expect((await hub.read("user", {}, ["page:1"])).hit).toBe(false);
    expect((await hub.read("user", {}, ["page:2"])).hit).toBe(false);
    expect((await hub.read("user", {}, ["42"])).hit).toBe(true);
  });

  it("should drop everything with a generation bump", async () => {
    const store = new MemoryCacheStore();
    const hub = new CacheHub({policies: {user: {ttl: 60}}}, new Map([["memory", store]]));
    await hub.write("user", {}, ["42"], {id: "42"});

    await hub.drop("user", {allEntries: true}, []);

    expect((await hub.read("user", {}, ["42"])).hit).toBe(false);
    expect(await store.version("user")).toBe(1);
  });

  it("should serve the fallback when the store fails and failOpen is on", async () => {
    const broken = new MemoryCacheStore();
    broken.get = async () => {
      throw new Error("connection refused");
    };
    const hub = new CacheHub({policies: {user: {ttl: 60}}}, new Map([["memory", broken]]));

    const result = await hub.read("user", {}, ["42"]);

    expect(result.hit).toBe(false);
    expect(hub.stats().errors).toBeGreaterThan(0);
  });

  it("should surface the failure when failOpen is false", async () => {
    const broken = new MemoryCacheStore();
    broken.get = async () => {
      throw new Error("connection refused");
    };
    const hub = new CacheHub(
      {policies: {user: {ttl: 60}}, failOpen: false},
      new Map([["memory", broken]])
    );

    await expect(hub.read("user", {}, ["42"])).rejects.toThrow(/Cache read .* failed/);
  });

  it("should build a memory store by default", () => {
    const hub = CacheHub.fromConfig({policies: {user: {}}});
    expect(hub.policyOf("user").target.kind).toBe("memory");
  });

  it("should refuse a redis store without a client", () => {
    expect(() => CacheHub.fromConfig({stores: {primary: {type: "redis", url: "redis://x"}}}))
      .toThrow(/does not open connections/);
  });

  it("should accept a ready made store", () => {
    const store = new MemoryCacheStore();
    const hub = CacheHub.fromConfig({stores: {primary: {store}}, policies: {user: {store: "primary"}}});

    expect(hub.policyOf("user").target).toBe(store);
  });

  it("should resolve a redis store over a client double", async () => {
    const store = new RedisCacheStore(new FakeRedis());
    const hub = CacheHub.fromConfig({stores: {primary: {store}}, policies: {user: {store: "primary", ttl: 10}}});

    await hub.write("user", {tags: () => ["user:42"]}, ["42"], {id: "42"});

    expect((await hub.read("user", {}, ["42"])).value).toEqual({id: "42"});
    expect(hub.policyOf("user").target.kind).toBe("redis");
  });
});

/**
 * A store that records the key and the ttl of every write, so a ttl decision is observable without
 * a clock and without reading the payload back
 */
function recordingStore(clock?: () => number) {
  const store = new MemoryCacheStore(clock);
  const writes: Array<{key: string; ttlMs: number}> = [];
  const set = store.set.bind(store);
  store.set = async (key: string, payload: Buffer, ttlMs: number): Promise<void> => {
    writes.push({key, ttlMs});
    return set(key, payload, ttlMs);
  };
  return {store, writes};
}

/**
 * The compressed flag of a payload: the high nibble, next to the format in the low one
 */
const isCompressed = (payload: Buffer | undefined): boolean => payload !== undefined && ((payload[0] >> 4) & 1) === 1;

describe("hub policy resolution", () => {

  it("should use the declared default store when a policy names none", () => {
    const hub = CacheHub.fromConfig({
      stores: {one: {type: "memory"}, two: {type: "memory"}},
      defaultStore: "two",
      policies: {user: {ttl: 10}}
    });

    expect(hub.policyOf("user").target).toBe(hub.storeOf("two"));
  });

  it("should fall back to the first store when no default is declared", () => {
    const hub = CacheHub.fromConfig({
      stores: {one: {type: "memory"}, two: {type: "memory"}},
      policies: {user: {ttl: 10}}
    });

    expect(hub.policyOf("user").target).toBe(hub.storeOf("one"));
  });

  it("should memoise the resolved policy", () => {
    const hub = CacheHub.fromConfig({policies: {user: {ttl: 10}}});

    expect(hub.policyOf("user")).toBe(hub.policyOf("user"));
  });

  it("should answer undefined for an unknown store", () => {
    expect(CacheHub.fromConfig().storeOf("missing")).toBeUndefined();
  });

  it("should construct without a configuration", () => {
    const hub = new CacheHub();

    /**
     * The hub is constructible on its own, which is what lets a test build one over a store double
     * without a declaration. With no policies every named policy is still refused rather than
     * defaulted, so a decorator can never cache into a policy nobody declared.
     */
    expect(hub.stats()).toEqual({hits: 0, misses: 0, writes: 0, drops: 0, errors: 0});
    expect(() => hub.policyOf("user")).toThrow(/not declared/);
  });

  it("should refuse an undeclared policy on the write path", async () => {
    const hub = CacheHub.fromConfig({policies: {user: {}}});

    await expect(hub.write("missing", {}, ["1"], {v: 1})).rejects.toThrow(/not declared/);
  });

  it("should refuse an undeclared policy on the drop path", async () => {
    const hub = CacheHub.fromConfig({policies: {user: {}}});

    await expect(hub.drop("missing", {key: () => "1"}, [])).rejects.toThrow(/not declared/);
  });
});

describe("hub keys", () => {

  it("should prefix every key with the namespace", async () => {
    const {store, writes} = recordingStore();
    const hub = new CacheHub(
      {namespace: "v9", policies: {user: {ttl: 60}}},
      new Map([["memory", store]])
    );

    await hub.write("user", {key: () => "42"}, [], {v: 1});

    expect(writes[0].key).toBe("v9:cache:{user}:user:v0:42");
  });

  it("should read the namespace once per boot", async () => {
    let calls = 0;
    const {store} = recordingStore();
    const hub = new CacheHub(
      {
        namespace: () => {
          calls++;
          return "v9";
        },
        policies: {user: {ttl: 60}}
      },
      new Map([["memory", store]])
    );

    await hub.write("user", {key: () => "a"}, [], {v: 1});
    await hub.read("user", {key: () => "a"}, []);
    await hub.drop("user", {allEntries: true}, []);

    expect(calls).toBe(1);
  });

  it("should keep a policy prefix between the policy and the generation", async () => {
    const {store, writes} = recordingStore();
    const hub = new CacheHub(
      {policies: {user: {ttl: 60, prefix: "find"}}},
      new Map([["memory", store]])
    );

    await hub.write("user", {key: () => "42"}, [], {v: 1});

    expect(writes[0].key).toBe("app:cache:{user}:user:find:v0:42");
  });

  it("should refuse a key above maxKeyLength", async () => {
    const {store} = recordingStore();
    const hub = new CacheHub(
      {policies: {user: {ttl: 60}}, maxKeyLength: 20},
      new Map([["memory", store]])
    );

    await expect(hub.write("user", {key: () => "x".repeat(50)}, [], {v: 1}))
      .rejects.toThrow(/limit is 20/);
  });

  it("should address every entry of an array key when dropping", async () => {
    const {store} = recordingStore();
    const hub = new CacheHub({policies: {user: {ttl: 60}}}, new Map([["memory", store]]));
    await hub.write("user", {key: () => "a"}, [], {v: "a"});
    await hub.write("user", {key: () => "b"}, [], {v: "b"});
    await hub.write("user", {key: () => "c"}, [], {v: "c"});

    await hub.drop("user", {key: () => ["a", "b"]}, []);

    expect((await hub.read("user", {key: () => "a"}, [])).hit).toBe(false);
    expect((await hub.read("user", {key: () => "b"}, [])).hit).toBe(false);
    expect((await hub.read("user", {key: () => "c"}, [])).hit).toBe(true);
  });

  it("should address only the first entry of an array key when reading", async () => {
    const {store, writes} = recordingStore();
    const hub = new CacheHub({policies: {user: {ttl: 60}}}, new Map([["memory", store]]));

    await hub.remember("user", {key: () => ["a", "b"]}, [], async () => ({v: 1}));

    /**
     * A read serves one value, so an array addresses its first entry. Pinned because the alternative
     * - writing the same value under two keys - would make a read of the second key answer for a
     * value the caller never asked for.
     */
    expect(writes).toHaveLength(1);
    expect(writes[0].key).toBe("app:cache:{user}:user:v0:a");
  });

  it("should skip a write when the key function returns null", async () => {
    const {store, writes} = recordingStore();
    const hub = new CacheHub({policies: {user: {ttl: 60}}}, new Map([["memory", store]]));

    await hub.write("user", {key: () => null}, ["42"], {v: 1});

    expect(writes).toHaveLength(0);
    expect(store.size()).toBe(0);
  });

  it("should produce without caching when a read key function returns null", async () => {
    const {store, writes} = recordingStore();
    const hub = new CacheHub({policies: {user: {ttl: 60}}}, new Map([["memory", store]]));
    let produced = 0;

    const outcome = await hub.remember("user", {key: () => null}, ["42"], async () => {
      produced++;
      return {v: 1};
    });

    /**
     * The value is still produced and returned - a caller asking for an entry it cannot name gets the
     * answer, it is just not remembered. Skipping the produce as well would break the method.
     */
    expect(produced).toBe(1);
    expect(outcome.value).toEqual({v: 1});
    expect(writes).toHaveLength(0);
    expect(store.size()).toBe(0);
  });

  it("should skip a drop when the key function returns null", async () => {
    const {store} = recordingStore();
    let removals = 0;
    const realDel = store.del.bind(store);
    store.del = async (keys: string[]): Promise<number> => {
      removals++;
      return realDel(keys);
    };
    const hub = new CacheHub({policies: {user: {ttl: 60}}}, new Map([["memory", store]]));

    await hub.drop("user", {key: () => null}, ["42"]);

    expect(removals).toBe(0);
  });

  it("should refuse an identity that is neither a string nor a number", async () => {
    const {store} = recordingStore();
    const hub = new CacheHub({policies: {user: {ttl: 60}}}, new Map([["memory", store]]));

    await expect(hub.write("user", {key: () => ({id: 1}) as any}, [], {v: 1}))
      .rejects.toThrow(/a string or a number is expected/);
  });
});

describe("hub ttl", () => {

  it("should let the decorator override the policy ttl", async () => {
    const {store, writes} = recordingStore();
    const hub = new CacheHub({policies: {user: {ttl: 60}}}, new Map([["memory", store]]));

    await hub.write("user", {ttl: 5}, ["42"], {v: 1});

    expect(writes[0].ttlMs).toBe(5000);
  });

  it("should let the decorator override the negative ttl", async () => {
    const {store, writes} = recordingStore();
    const hub = new CacheHub({policies: {user: {ttl: 60}}}, new Map([["memory", store]]));

    await hub.remember("user", {key: () => "42", negativeTtl: 3}, [], async () => null);

    /**
     * The policy disables negative caching, so without the override nothing would be stored at all -
     * a decorator option that silently lost to the policy would read as "negative caching is broken".
     */
    expect(writes).toHaveLength(1);
    expect(writes[0].ttlMs).toBe(3000);
  });

  it("should let the decorator turn negative caching off", async () => {
    const {store, writes} = recordingStore();
    const hub = new CacheHub({policies: {user: {ttl: 60, negativeTtl: 30}}}, new Map([["memory", store]]));

    await hub.remember("user", {key: () => "42", negativeTtl: 0}, [], async () => null);

    expect(writes).toHaveLength(0);
  });

  it("should apply the decorator jitter over the policy ttl", async () => {
    const {store, writes} = recordingStore();
    const hub = new CacheHub(
      {policies: {user: {ttl: 10, jitter: 0}}},
      new Map([["memory", store]]),
      () => Date.now(),
      () => 1
    );

    await hub.write("user", {jitter: 0.5}, ["42"], {v: 1});

    expect(writes[0].ttlMs).toBe(15000);
  });

  it("should spread a batch written together", async () => {
    const {store, writes} = recordingStore();
    const samples = [0, 0.5, 1];
    let index = 0;
    const hub = new CacheHub(
      {policies: {user: {ttl: 10, jitter: 0.2}}},
      new Map([["memory", store]]),
      () => Date.now(),
      () => samples[index++ % samples.length]
    );

    for (const key of ["a", "b", "c"]) {
      await hub.write("user", {key: () => key}, [], {v: key});
    }

    /** the point of jitter: a warm-up batch must not expire in the same millisecond */
    expect(new Set(writes.map(write => write.ttlMs)).size).toBe(3);
  });

  it("should compress a value above the configured threshold", async () => {
    const {store, writes} = recordingStore();
    const hub = new CacheHub(
      {policies: {user: {ttl: 60}}, compressOver: 16},
      new Map([["memory", store]])
    );

    await hub.write("user", {key: () => "k"}, [], {text: "x".repeat(200)});

    expect(isCompressed(await store.get(writes[0].key!))).toBe(true);
  });

  it("should leave a value at the threshold uncompressed", async () => {
    const value = {text: "x".repeat(200)};
    const size = Buffer.byteLength(JSON.stringify(value));
    const {store, writes} = recordingStore();
    const hub = new CacheHub(
      {policies: {user: {ttl: 60}}, compressOver: size},
      new Map([["memory", store]])
    );

    await hub.write("user", {key: () => "k"}, [], value);

    /** the threshold is exclusive: a value of exactly that size is still sent uncompressed */
    expect(isCompressed(await store.get(writes[0].key!))).toBe(false);
  });

  it("should not compress when compressOver is zero", async () => {
    const {store, writes} = recordingStore();
    const hub = new CacheHub(
      {policies: {user: {ttl: 60}}, compressOver: 0},
      new Map([["memory", store]])
    );

    await hub.write("user", {key: () => "k"}, [], {text: "x".repeat(5000)});

    expect(isCompressed(await store.get(writes[0].key!))).toBe(false);
  });
});

describe("hub single flight", () => {

  const options = {key: () => "k"};

  it("should run the producer once for concurrent callers", async () => {
    const {store} = recordingStore();
    const hub = new CacheHub({policies: {user: {ttl: 60}}}, new Map([["memory", store]]));
    let produced = 0;
    const produce = async (): Promise<any> => {
      produced++;
      await new Promise(resolve => setTimeout(resolve, 10));
      return {v: produced};
    };

    const [first, second] = await Promise.all([
      hub.remember("user", options, [], produce),
      hub.remember("user", options, [], produce)
    ]);

    expect(produced).toBe(1);
    expect(first.value).toEqual(second.value);
  });

  it("should let a waiter produce the value when the flight outlives lockTimeout", async () => {
    const {store} = recordingStore();
    const hub = new CacheHub(
      {policies: {user: {ttl: 60}}, lockTimeout: 20},
      new Map([["memory", store]])
    );
    let release: (value: any) => void = () => undefined;
    const stalled = new Promise<any>(resolve => {
      release = resolve;
    });
    let produced = 0;

    const flight = hub.remember("user", options, [], () => stalled.then(value => {
      produced++;
      return value;
    }));
    const waiter = hub.remember("user", options, [], async () => {
      produced++;
      return "from-the-waiter";
    });

    /**
     * The point of the bound: a stalled producer must not hold every later caller for that key for
     * as long as the stall lasts.
     */
    expect((await waiter).value).toBe("from-the-waiter");
    expect(produced).toBe(1);
    expect(hub.stats().errors).toBe(1);

    release("from-the-flight");
    expect((await flight).value).toBe("from-the-flight");
  });

  it("should still use a flight that has already settled", async () => {
    const {store} = recordingStore();
    const hub = new CacheHub(
      {policies: {user: {ttl: 60}}, lockTimeout: 0},
      new Map([["memory", store]])
    );
    let produced = 0;
    const produce = async (): Promise<any> => {
      produced++;
      await Promise.resolve();
      return {v: produced};
    };

    const [first, second] = await Promise.all([
      hub.remember("user", options, [], produce),
      hub.remember("user", options, [], produce)
    ]);

    /** a zero budget must not discard a value that is already there */
    expect(produced).toBe(1);
    expect(first.value).toEqual(second.value);
  });

  it("should forget the flight once it has settled", async () => {
    const {store} = recordingStore();
    const hub = new CacheHub({policies: {user: {ttl: 60}}}, new Map([["memory", store]]));
    let produced = 0;
    const produce = async (): Promise<any> => {
      produced++;
      return {v: produced};
    };

    await hub.remember("user", options, [], produce);
    await hub.remember("user", options, [], produce);

    expect(produced).toBe(2);
  });

  it("should report the produced value as not cached", async () => {
    const {store} = recordingStore();
    const hub = new CacheHub({policies: {user: {ttl: 60}}}, new Map([["memory", store]]));

    const outcome = await hub.remember("user", options, [], async () => ({v: 1}));

    expect(outcome).toEqual({value: {v: 1}, cached: false});
  });
});

describe("hub statistics", () => {

  it("should count a remembered null as a hit", async () => {
    const {store} = recordingStore();
    const hub = new CacheHub({policies: {user: {ttl: 60, negativeTtl: 5}}}, new Map([["memory", store]]));

    await hub.remember("user", {key: () => "42"}, [], async () => null);
    const result = await hub.read("user", {key: () => "42"}, []);

    expect(result).toMatchObject({hit: true, value: null, negative: true});
    expect(hub.stats().hits).toBe(1);
  });

  it("should answer a copy so a caller cannot write the counters", async () => {
    const hub = CacheHub.fromConfig();
    const stats = hub.stats();

    stats.hits = 99;

    expect(hub.stats().hits).toBe(0);
  });

  it("should count a dropped entry", async () => {
    const {store} = recordingStore();
    const hub = new CacheHub({policies: {user: {ttl: 60}}}, new Map([["memory", store]]));
    await hub.write("user", {key: () => "42"}, [], {v: 1});

    await hub.drop("user", {key: () => "42"}, []);

    expect(hub.stats()).toMatchObject({writes: 1, drops: 1, hits: 0, misses: 0, errors: 0});
  });
});

describe("hub failures", () => {

  const broken = (failures: string[]): MemoryCacheStore => {
    const store = new MemoryCacheStore();
    for (const failure of failures) {
      (store as any)[failure] = async (): Promise<any> => {
        throw new Error("connection refused");
      };
    }
    return store;
  };

  it("should count and swallow a drop failure when failOpen is on", async () => {
    const hub = new CacheHub(
      {policies: {user: {ttl: 60}}},
      new Map([["memory", broken(["del"]) ]])
    );

    await expect(hub.drop("user", {key: () => "42"}, [])).resolves.toBeUndefined();
    expect(hub.stats().errors).toBe(1);
  });

  it("should surface a drop failure when failOpen is off", async () => {
    const hub = new CacheHub(
      {policies: {user: {ttl: 60}}, failOpen: false},
      new Map([["memory", broken(["del"]) ]])
    );

    await expect(hub.drop("user", {key: () => "42"}, []))
      .rejects.toThrow(/Cache drop .* failed: connection refused/);
  });

  it("should surface a corrupt entry when failOpen is off", async () => {
    const store = new MemoryCacheStore();
    const hub = new CacheHub(
      {policies: {user: {ttl: 60}}, failOpen: false},
      new Map([["memory", store]])
    );
    await store.set("app:cache:{user}:user:v0:42", Buffer.from([9, 1, 2]), 60000);

    /**
     * A corrupt entry is refused by name rather than repaired, so a format change or a wrong prefix
     * is visible instead of behaving like an empty cache.
     */
    await expect(hub.read("user", {key: () => "42"}, [])).rejects.toThrow(/payload format 9/);
  });

  it("should keep going when the generation cannot be read", async () => {
    const hub = new CacheHub(
      {policies: {user: {ttl: 60}}},
      new Map([["memory", broken(["version"]) ]])
    );

    const result = await hub.read("user", {key: () => "42"}, []);

    expect(result.hit).toBe(false);
    expect(hub.stats().errors).toBeGreaterThan(0);
  });
});

describe("hub generations", () => {

  let clock: number;
  let versions: number;
  let store: MemoryCacheStore;

  beforeEach(() => {
    clock = 1000;
    versions = 0;
    store = new MemoryCacheStore(() => clock);
    const realVersion = store.version.bind(store);
    store.version = async (name: string): Promise<number> => {
      versions++;
      return realVersion(name);
    };
  });

  const hubOf = (): CacheHub => new CacheHub(
    {policies: {user: {ttl: 60}}},
    new Map([["memory", store]]),
    () => clock
  );

  it("should memoise the generation so a read does not pay a round trip", async () => {
    const hub = hubOf();

    await hub.write("user", {key: () => "a"}, [], {v: 1});
    await hub.write("user", {key: () => "b"}, [], {v: 2});

    expect(versions).toBe(1);
  });

  it("should read the generation again once the memo has expired", async () => {
    const hub = hubOf();
    await hub.write("user", {key: () => "a"}, [], {v: 1});
    expect(versions).toBe(1);

    clock += 1001;
    await hub.read("user", {key: () => "a"}, []);

    expect(versions).toBe(2);
  });

  it("should drop the memo after a flush so the new generation is used", async () => {
    const hub = hubOf();
    await hub.write("user", {key: () => "a"}, [], {v: 1});

    await hub.drop("user", {allEntries: true}, []);
    const result = await hub.read("user", {key: () => "a"}, []);

    /**
     * A flush bumps the generation, and the memo has to let go of the old one or the very next read
     * would rebuild the key it has just made unreachable.
     */
    expect(result.hit).toBe(false);
    expect(versions).toBe(2);
    expect(await store.version("user")).toBe(1);
  });
});

/**
 * The smallest client that satisfies `RedisClientLike`, proving the seam needs no adapter.
 */
class FakeRedis {
  private _values: Map<string, string> = new Map();
  private _sets: Map<string, Set<string>> = new Map();

  async get(key: string): Promise<string | null> {
    return this._values.get(key) ?? null;
  }

  async set(key: string, value: string): Promise<any> {
    this._values.set(key, value);
    return "OK";
  }

  async unlink(keys: string[]): Promise<number> {
    return this.del(keys);
  }

  async del(keys: string[]): Promise<number> {
    let removed = 0;
    for (const key of keys) {
      if (this._values.delete(key)) {
        removed++;
      }
      this._sets.delete(key);
    }
    return removed;
  }

  async sadd(key: string, members: string[]): Promise<number> {
    const set = this._sets.get(key) ?? new Set<string>();
    const before = set.size;
    for (const member of members) {
      set.add(member);
    }
    this._sets.set(key, set);
    return set.size - before;
  }

  async smembers(key: string): Promise<string[]> {
    return [...(this._sets.get(key) ?? [])];
  }

  async srem(key: string, members: string[]): Promise<number> {
    const set = this._sets.get(key);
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
    const next = Number(this._values.get(key) ?? 0) + 1;
    this._values.set(key, String(next));
    return next;
  }
}
