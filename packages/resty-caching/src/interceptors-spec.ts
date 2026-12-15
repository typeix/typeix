import {Injectable} from "@typeix/di";
import {Module, ModuleInjector} from "@typeix/modules";
import {CacheDrop, Cached, CacheWrite} from "./decorators/cache";
import {CachingConfiguration} from "./decorators/configuration";
import {CacheHub} from "./hub";
import {MemoryCacheStore} from "./store/memory";

/**
 * The branches of the write and drop interceptors, which the read path never reaches: a failing
 * write, `dropOnError: false`, `before: true`, and a method that returns `undefined`.
 */
describe("write and drop interceptors", () => {

  let hub: CacheHub;
  let store: MemoryCacheStore;

  @Injectable()
  class Service {
    failOnSave = false;
    undefinedRead = false;

    @Cached("user", {key: ([id]) => id})
    async find(id: string): Promise<any> {
      if (this.undefinedRead) {
        return undefined;
      }
      return {id};
    }

    @CacheWrite("user", {key: ([id]) => id})
    async save(id: string): Promise<{id: string}> {
      if (this.failOnSave) {
        throw new Error("database is down");
      }
      return {id};
    }

    @CacheWrite("user", {key: ([id]) => id, dropOnError: false})
    async saveKeepingEntry(id: string): Promise<{id: string}> {
      throw new Error("database is down");
    }

    @CacheDrop("user", {key: ([id]) => id, before: true})
    async removeBefore(id: string): Promise<void> {
      if (id === "boom") {
        throw new Error("delete failed");
      }
    }

    @CacheWrite("user", {key: ([id]) => id})
    async saveNothing(id: string): Promise<undefined> {
      return undefined;
    }
  }

  @CachingConfiguration({
    stores: {primary: {type: "memory"}},
    policies: {user: {store: "primary", ttl: 60, negativeTtl: 5}, other: {store: "primary", prefix: "app"}}
  })
  @Module({providers: [Service], shared_providers: []})
  class Application {
  }

  let service: Service;

  beforeAll(async () => {
    const injector = await ModuleInjector.createAndResolve(Application, []);
    hub = injector.getSharedInjector()!.get(CacheHub);
    service = injector.getInjector(Application).get(Service);
    store = hub.storeOf("primary") as MemoryCacheStore;
  });

  beforeEach(() => {
    store.clear();
    service.failOnSave = false;
    service.undefinedRead = false;
  });

  it("should evict the entry when a write fails", async () => {
    await service.save("42");
    expect((await hub.read("user", {key: () => "42"}, [])).hit).toBe(true);

    service.failOnSave = true;
    await expect(service.save("42")).rejects.toThrow("database is down");

    expect((await hub.read("user", {key: () => "42"}, [])).hit).toBe(false);
  });

  it("should keep the entry when dropOnError is false", async () => {
    await service.save("42");

    await expect(service.saveKeepingEntry("42")).rejects.toThrow("database is down");

    expect((await hub.read("user", {key: () => "42"}, [])).hit).toBe(true);
  });

  it("should evict before the method runs when before is true", async () => {
    await service.save("boom");

    await expect(service.removeBefore("boom")).rejects.toThrow("delete failed");

    /** the drop happened first, so a failing delete still leaves nothing readable behind */
    expect((await hub.read("user", {key: () => "boom"}, [])).hit).toBe(false);
  });

  it("should drop after the method runs by default", async () => {
    await service.save("42");
    await service.removeBefore("42");

    expect((await hub.read("user", {key: () => "42"}, [])).hit).toBe(false);
  });

  it("should run a method returning undefined without caching it", async () => {
    service.undefinedRead = true;
    const first = await service.find("42");
    const second = await service.find("42");

    expect(first).toBeUndefined();
    expect(second).toBeUndefined();
    expect((await hub.read("user", {key: () => "42"}, [])).hit).toBe(false);
  });

  it("should write nothing when a @CacheWrite method returns undefined", async () => {
    const result = await service.saveNothing("42");

    /**
     * The executor treats an undefined result as "not computed yet" and would run the method again,
     * so the value is handed back through `invoke()` rather than transformed - and nothing is stored,
     * because a later read could never serve it.
     */
    expect(result).toBeUndefined();
    expect(store.size()).toBe(0);
  });

  it("should apply a policy prefix to its tags", async () => {
    await hub.write("other", {tags: () => ["list"]}, ["1"], [1]);

    const generation = {policy: "other", version: await store.version("other")};
    expect(await store.keysOfTag("app:list", generation)).toHaveLength(1);
  });

  it("should ignore tags that are not a string array", async () => {
    await hub.write("user", {tags: (() => "not-a-list") as any}, ["1"], [1]);

    expect(store.size()).toBe(1);
  });

  it("should report an undeclared store by name", () => {
    const hubWithoutStores = new CacheHub({policies: {user: {store: "missing"}}}, new Map());
    expect(() => hubWithoutStores.policyOf("user")).toThrow(/names store "missing", which is not declared/);
  });

  it("should answer the uncovered read of a corrupt entry", async () => {
    await store.set("app:cache:{user}:user:v0:42", Buffer.from([9, 1, 2]), 60000);

    /** format 9 is refused, and failOpen turns the refusal into a miss */
    expect((await hub.read("user", {key: () => "42"}, [])).hit).toBe(false);
    expect(hub.stats().errors).toBeGreaterThan(0);
  });
});

/**
 * The failure table of the README, exercised through the decorators rather than through the hub:
 * an unreachable store must not take the application down with it, and a `@CacheDrop` must not lose
 * the method's result.
 */
describe("caching interceptors when the store is down", () => {

  @Injectable()
  class Service {
    @Cached("user", {key: ([id]) => id})
    async find(id: string): Promise<{id: string}> {
      return {id};
    }

    @CacheWrite("user", {key: ([id]) => id})
    async save(id: string): Promise<{id: string}> {
      return {id};
    }

    @CacheDrop("user", {key: ([id]) => id})
    async remove(id: string): Promise<string> {
      return `removed-${id}`;
    }
  }

  @CachingConfiguration({
    stores: {primary: {type: "memory"}},
    policies: {user: {store: "primary", ttl: 60}}
  })
  @Module({providers: [Service], shared_providers: []})
  class OpenApplication {
  }

  @CachingConfiguration({
    stores: {primary: {type: "memory"}},
    failOpen: false,
    policies: {user: {store: "primary", ttl: 60}}
  })
  @Module({providers: [Service], shared_providers: []})
  class ClosedApplication {
  }

  const takeDown = (store: MemoryCacheStore): void => {
    for (const operation of ["get", "set", "del", "version", "bumpVersion", "keysOfTag", "addTag", "untag"] as const) {
      (store as any)[operation] = async (): Promise<any> => {
        throw new Error("connection refused");
      };
    }
  };

  const boot = async (application: Function): Promise<{hub: CacheHub; service: Service; store: MemoryCacheStore}> => {
    const injector = await ModuleInjector.createAndResolve(application, []);
    const hub = injector.getSharedInjector()!.get(CacheHub);
    return {
      hub,
      service: injector.getInjector(application).get(Service),
      store: hub.storeOf("primary") as MemoryCacheStore
    };
  };

  it("should serve the method when the store is unreachable and failOpen is on", async () => {
    const {service, store, hub} = await boot(OpenApplication);
    takeDown(store);

    await expect(service.find("42")).resolves.toEqual({id: "42"});
    expect(hub.stats().errors).toBeGreaterThan(0);
  });

  it("should fail the call when the store is unreachable and failOpen is off", async () => {
    const {service, store} = await boot(ClosedApplication);
    takeDown(store);

    await expect(service.find("42")).rejects.toThrow(/connection refused/);
  });

  it("should return the method result when a drop fails", async () => {
    const {service, store} = await boot(OpenApplication);
    takeDown(store);

    /**
     * A drop that fails leaves the cache stale, which is recoverable; throwing here would turn a
     * stale cache into a failed request and lose the work the method just did.
     */
    await expect(service.remove("42")).resolves.toBe("removed-42");
  });

  it("should return the method result when a write fails", async () => {
    const {service, store} = await boot(OpenApplication);
    takeDown(store);

    await expect(service.save("42")).resolves.toEqual({id: "42"});
  });
});

describe("caching a useValue provider", () => {

  @Injectable()
  class Decorated {
    calls = 0;

    @Cached("user", {key: ([id]) => id})
    async find(id: string): Promise<{id: string}> {
      this.calls++;
      return {id};
    }
  }

  @CachingConfiguration({
    stores: {primary: {type: "memory"}},
    policies: {user: {store: "primary", ttl: 60}}
  })
  @Module({providers: [{provide: Decorated, useValue: new Decorated()}], shared_providers: []})
  class Application {
  }

  it("should leave a decorator on a value provider inert", async () => {
    const injector = await ModuleInjector.createAndResolve(Application, []);
    const store = injector.getSharedInjector()!.get(CacheHub).storeOf("primary") as MemoryCacheStore;
    const decorated = injector.getInjector(Application).get(Decorated);

    await decorated.find("42");
    await decorated.find("42");

    /**
     * A value provider is never scanned for method metadata, so the interceptor is never registered
     * and the decorator does nothing at all. Documented because the failure is silent: the method
     * runs every time and the cache stays empty.
     */
    expect(decorated.calls).toBe(2);
    expect(store.size()).toBe(0);
  });
});
