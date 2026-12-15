import {Injectable} from "@typeix/di";
import {Module, ModuleInjector} from "@typeix/modules";
import {CacheDrop, Cached, CacheWrite} from "./decorators/cache";
import {CachingConfiguration} from "./decorators/configuration";
import {CacheHub} from "./hub";
import {MemoryCacheStore} from "./store/memory";

describe("caching decorators on a service", () => {

  let reads = 0;
  let writes = 0;
  let drops = 0;

  @Injectable()
  class UserService {
    @Cached("user", {key: ([id]) => id, tags: ([id]) => [`user:${id}`]})
    async find(id: string): Promise<{id: string}> {
      reads++;
      return {id};
    }

    @CacheWrite("user", {key: ([user]) => user.id, tags: ([user]) => [`user:${user.id}`]})
    async save(user: {id: string}): Promise<{id: string}> {
      writes++;
      return user;
    }

    @CacheDrop("user", {key: ([id]) => id})
    async remove(id: string): Promise<void> {
      drops++;
    }

    @CacheDrop("user", {allEntries: true})
    async importAll(): Promise<void> {
    }
  }

  @CachingConfiguration({
    stores: {primary: {type: "memory"}},
    policies: {user: {store: "primary", ttl: 60, negativeTtl: 5}}
  })
  @Module({providers: [UserService], shared_providers: []})
  class Application {
  }

  let hub: CacheHub;
  let service: UserService;
  let store: MemoryCacheStore;

  beforeAll(async () => {
    const injector = await ModuleInjector.createAndResolve(Application, []);
    hub = injector.getSharedInjector()!.get(CacheHub);
    service = injector.getInjector(Application).get(UserService);
    store = hub.storeOf("primary") as MemoryCacheStore;
  });

  beforeEach(async () => {
    reads = 0;
    writes = 0;
    drops = 0;
    /**
     * A full clear, because `allEntries` is deliberately not a delete: it bumps the generation and
     * lets the previous one expire, so entries of earlier tests would otherwise still be live.
     */
    store.clear();
    await hub.drop("user", {allEntries: true}, []);
  });

  it("should publish one shared hub", () => {
    expect(hub).toBeInstanceOf(CacheHub);
  });

  it("should serve the second call from the cache", async () => {
    const first = await service.find("42");
    const second = await service.find("42");

    expect(first).toEqual({id: "42"});
    expect(second).toEqual({id: "42"});
    expect(reads).toBe(1);
    expect(hub.stats().hits).toBe(1);
    expect(hub.stats().misses).toBeGreaterThanOrEqual(1);
  });

  it("should key different arguments apart", async () => {
    await service.find("42");
    await service.find("43");

    expect(reads).toBe(2);
    expect(store.size()).toBe(2);
  });

  it("should refresh the entry through @CacheWrite", async () => {
    await service.find("42");
    await service.save({id: "42"});
    expect(writes).toBe(1);
    await service.find("42");

    /** the write stored the entity, so the read never reached the service */
    expect(reads).toBe(1);
  });

  it("should evict one entry by key in @CacheDrop", async () => {
    await service.find("42");
    await service.remove("42");
    await service.find("42");

    expect(drops).toBe(1);
    expect(reads).toBe(2);
  });

  it("should leave the other entries alone when dropping one key", async () => {
    await service.find("42");
    await service.find("43");
    await service.remove("42");
    await service.find("43");

    expect(reads).toBe(2);
  });

  it("should evict every entry with allEntries", async () => {
    await service.find("42");
    await service.find("43");
    const live = store.size();

    await service.importAll();
    await service.find("42");
    await service.find("43");

    expect(reads).toBe(4);
    /**
     * The tradeoff, asserted rather than implied: a generation bump does not delete, so the old
     * values are still in the store and expire by ttl. That is what keeps the operation O(1) and
     * deploys safe, and it is why the namespace carries a version.
     */
    expect(store.size()).toBe(live + 2);
  });

  it("should keep tag sets in sync with a key drop", async () => {
    await service.find("42");
    const scope = {policy: "user", version: await store.version("user")};
    const [key] = await store.keysOfTag("user:42", scope);

    expect(key).toBeDefined();
    await service.remove("42");

    expect(await store.keysOfTag("user:42", scope)).toEqual([]);
  });

  it("should run the handler once for two concurrent calls", async () => {
    const [first, second] = await Promise.all([service.find("99"), service.find("99")]);

    expect(first).toEqual({id: "99"});
    expect(second).toEqual({id: "99"});
    expect(reads).toBe(1);
  });
});

describe("typeix module wiring", () => {

  it("should refuse a sync method at decoration time", () => {
    expect(() => {
      class Broken {
        @Cached("user")
        find(id: string): string {
          return id;
        }
      }
      return new Broken();
    }).toThrow(/needs a Promise-returning method/);
  });

  it("should refuse two caching operations on one method", () => {
    expect(() => {
      class Broken {
        @Cached("user")
        @CacheWrite("user")
        async find(id: string): Promise<string> {
          return id;
        }
      }
      return new Broken();
    }).toThrow(/one caching operation per method/);
  });

  it("should refuse a decorator on a getter", () => {
    expect(() => {
      class Broken {
        @Cached("user")
        get value(): Promise<string> {
          return Promise.resolve("v");
        }
      }
      return new Broken();
    }).toThrow(/not a method/);
  });

  it("should refuse an implicit full flush", () => {
    expect(() => CacheDrop("user")).toThrow(/needs one of key, tags or allEntries/);
  });

  it("should refuse an unknown policy when a decorator names one", async () => {
    const hub = CacheHub.fromConfig({policies: {user: {ttl: 10}}});

    await expect(hub.read("missing", {}, [])).rejects.toThrow(/not declared/);
  });

  it("should refuse an empty policy name", () => {
    expect(() => Cached("")).toThrow(/a policy name is required/);
    expect(() => CacheWrite("")).toThrow(/a policy name is required/);
    expect(() => CacheDrop("", {key: () => "1"})).toThrow(/a policy name is required/);
  });

  it("should refuse a bare @CacheDrop before it looks at the policy name", () => {
    /**
     * The options guard runs first, so a bare `@CacheDrop("")` reports the missing option rather than
     * the empty name. Both are refusals; the order is asserted so the message stays explainable.
     */
    expect(() => CacheDrop("")).toThrow(/needs one of key, tags or allEntries/);
  });

  it("should name the class and the method in a combined-operation refusal", () => {
    expect(() => {
      class Account {
        @Cached("user")
        @CacheWrite("user")
        async find(id: string): Promise<string> {
          return id;
        }
      }
      return new Account();
    }).toThrow(/Account#find/);
  });
});

describe("caching decorators, every shape", () => {

  let reads = 0;
  let drops = 0;

  @Injectable()
  class AccountService {
    @Cached("user", {key: ([id]) => id, tags: ["accounts"]})
    async find(id: string): Promise<{id: string}> {
      reads++;
      return {id};
    }

    /** the common shape: a precise key and the tags the entry also belongs to */
    @CacheDrop("user", {key: ([id]) => id, tags: ([id]) => [`user:${id}`, "accounts"]})
    async remove(id: string): Promise<void> {
      drops++;
    }

    @CacheWrite("user")
    async saveWithoutKey(user: {id: string}): Promise<{id: string}> {
      return user;
    }

    @Cached("user", {key: ([id]) => id, negativeTtl: 30})
    async missing(id: string): Promise<null> {
      return null;
    }
  }

  @CachingConfiguration({
    stores: {primary: {type: "memory"}},
    defaultStore: "primary",
    policies: {user: {ttl: 60}}
  })
  @Module({providers: [AccountService], shared_providers: []})
  class Application {
  }

  let hub: CacheHub;
  let service: AccountService;
  let store: MemoryCacheStore;

  beforeAll(async () => {
    const injector = await ModuleInjector.createAndResolve(Application, []);
    hub = injector.getSharedInjector()!.get(CacheHub);
    service = injector.getInjector(Application).get(AccountService);
    store = hub.storeOf("primary") as MemoryCacheStore;
  });

  beforeEach(() => {
    reads = 0;
    drops = 0;
    store.clear();
  });

  it("should serve from the default store when a policy names none", async () => {
    await service.find("42");
    await service.find("42");

    expect(reads).toBe(1);
    expect(store.size()).toBe(1);
  });

  it("should index an entry under a static tag list", async () => {
    await service.find("42");

    const scope = {policy: "user", version: await store.version("user")};

    expect(await store.keysOfTag("accounts", scope)).toHaveLength(1);
  });

  it("should evict by key and by tag together", async () => {
    await service.find("42");
    const scope = {policy: "user", version: await store.version("user")};
    const [key] = await store.keysOfTag("accounts", scope);

    await service.remove("42");

    expect(drops).toBe(1);
    expect(await store.get(key!)).toBeUndefined();
    expect(await store.keysOfTag("accounts", scope)).toEqual([]);
  });

  it("should write through a method with no key function", async () => {
    await service.saveWithoutKey({id: "42"});

    /** the default key encodes the arguments in order, so no key function is needed for one argument */
    expect(store.size()).toBe(1);
  });

  it("should remember a null for the decorator negativeTtl", async () => {
    await service.missing("42");

    /**
     * The policy declares no `negativeTtl`, so without the decorator option nothing would be stored
     * and every call for a missing id would reach the service.
     */
    expect(store.size()).toBe(1);
    const outcome = await hub.read("user", {key: () => "42"}, ["42"]);
    expect(outcome).toMatchObject({hit: true, value: null, negative: true});
  });

  it("should carry the class and method identity on the operation", async () => {
    const read = jest.spyOn(CacheHub.prototype, "read");

    await service.find("42");

    /** the identity is for messages only and is deliberately not part of the key */
    expect((read.mock.calls[0][1] as any).method).toBe("AccountService#find");
    read.mockRestore();
  });
});

describe("caching decorators when the method fails", () => {

  let evicted = 0;

  @Injectable()
  class FragileService {
    @CacheDrop("user", {key: () => "42"})
    async removeAfter(): Promise<void> {
      throw new Error("database is down");
    }

    @CacheDrop("user", {key: () => "42", before: true})
    async removeBefore(): Promise<void> {
      evicted++;
      throw new Error("database is down");
    }
  }

  @CachingConfiguration({
    stores: {primary: {type: "memory"}},
    policies: {user: {store: "primary", ttl: 60}}
  })
  @Module({providers: [FragileService], shared_providers: []})
  class Application {
  }

  let store: MemoryCacheStore;
  let service: FragileService;

  beforeAll(async () => {
    const injector = await ModuleInjector.createAndResolve(Application, []);
    store = injector.getSharedInjector()!.get(CacheHub).storeOf("primary") as MemoryCacheStore;
    service = injector.getInjector(Application).get(FragileService);
  });

  beforeEach(async () => {
    evicted = 0;
    store.clear();
    await store.set("app:cache:{user}:user:v0:42", Buffer.from("1"), 60000);
  });

  it("should leave the entry alone when the drop runs after a failure", async () => {
    /**
     * The default is after, so a rejected operation does not throw away a good entry - the value the
     * cache holds is still the one the database holds.
     */
    await expect(service.removeAfter()).rejects.toThrow(/database is down/);

    expect(await store.get("app:cache:{user}:user:v0:42")).toBeDefined();
  });

  it("should evict before the method runs when before is true", async () => {
    /**
     * A delete that fails half way must not leave a readable entry behind, which is the only reason
     * `before` exists.
     */
    await expect(service.removeBefore()).rejects.toThrow(/database is down/);

    expect(await store.get("app:cache:{user}:user:v0:42")).toBeUndefined();
  });
});

describe("caching across modules", () => {

  @Injectable()
  class FeatureService {
    @Cached("user", {key: ([id]) => id})
    async find(id: string): Promise<{id: string}> {
      return {id};
    }
  }

  @Module({providers: [FeatureService], shared_providers: []})
  class FeatureModule {
  }

  @CachingConfiguration({
    stores: {primary: {type: "memory"}},
    policies: {user: {store: "primary", ttl: 60}}
  })
  @Module({providers: [], shared_providers: [], imports: [FeatureModule]})
  class Application {
  }

  it("should reach the hub from a service in an imported module", async () => {
    const injector = await ModuleInjector.createAndResolve(Application, []);
    const service = injector.getInjector(FeatureModule).get(FeatureService);

    await service.find("42");
    await service.find("42");

    /**
     * Module injectors are siblings under one shared injector, so a hub registered on the root module
     * would be invisible here - and a cache that silently caches nothing in a feature module is the
     * outcome this is asserted against. The interceptor resolves the hub off `method.injector`, so a
     * failure to reach it would surface as an undeclared policy rather than as a miss.
     */
    const hub = injector.getSharedInjector()!.get(CacheHub);
    expect(hub.stats().hits).toBe(1);
  });
});
