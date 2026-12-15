import {Injectable} from "@typeix/di";
import {Module, ModuleInjector} from "@typeix/modules";
import {CacheHub} from "./hub";
import {
  CachingConfiguration,
  cachingConfigurationOf,
  mergeCachingConfiguration
} from "./decorators/configuration";
import {Cached} from "./decorators/cache";
import {MemoryCacheStore} from "./store/memory";

describe("CachingConfiguration", () => {

  it("should accept a configuration with nothing declared", async () => {
    @CachingConfiguration()
    @Module({providers: [], shared_providers: []})
    class Application {
    }

    const injector = await ModuleInjector.createAndResolve(Application, []);
    const hub = injector.getSharedInjector()!.get(CacheHub);

    /**
     * An empty declaration still boots: the hub gets one memory store and no policies, so every
     * decorator fails loudly on its undeclared policy rather than silently caching into nowhere.
     */
    expect(hub.storeOf("memory")).toBeInstanceOf(MemoryCacheStore);
    expect(() => hub.policyOf("user")).toThrow(/not declared/);
  });

  it("should refuse a configuration that is not an object", () => {
    expect(() => CachingConfiguration(null as any)).toThrow(/must be an object/);
    expect(() => CachingConfiguration("primary" as any)).toThrow(/must be an object/);
  });

  it("should refuse an unknown store type", () => {
    expect(() => CachingConfiguration({stores: {primary: {type: "memcached" as any}}}))
      .toThrow(/expected memory or redis/);
  });

  it("should refuse a redis store without a url", () => {
    expect(() => CachingConfiguration({stores: {primary: {type: "redis"}}}))
      .toThrow(/redis without a url/);
  });

  it("should accept a redis store with a url", () => {
    expect(() => CachingConfiguration({stores: {primary: {type: "redis", url: "redis://localhost"}}}))
      .not.toThrow();
  });

  it("should accept a ready made store and skip its verification", () => {
    const store = new MemoryCacheStore();
    expect(() => CachingConfiguration({stores: {primary: {store}}}))
      .not.toThrow();
  });

  it("should refuse a non positive ttl", () => {
    expect(() => CachingConfiguration({policies: {user: {ttl: 0}}}))
      .toThrow(/expected a positive number of seconds/);
    expect(() => CachingConfiguration({policies: {user: {ttl: Number.NaN}}}))
      .toThrow(/expected a positive number of seconds/);
  });

  it("should refuse a jitter outside the range", () => {
    expect(() => CachingConfiguration({policies: {user: {jitter: 1}}}))
      .toThrow(/expected \[0, 1\)/);
    expect(() => CachingConfiguration({policies: {user: {jitter: -0.1}}}))
      .toThrow(/expected \[0, 1\)/);
  });

  it("should refuse a policy that names an undeclared store", () => {
    expect(() => CachingConfiguration({policies: {user: {store: "missing"}}}))
      .toThrow(/names store "missing", which is not declared/);
  });

  it("should refuse an undeclared defaultStore", () => {
    expect(() => CachingConfiguration({defaultStore: "missing"}))
      .toThrow(/defaultStore "missing" is not declared/);
  });

  it("should copy the declaration so a later mutation cannot reach the boot", () => {
    const declared = {policies: {user: {ttl: 60}}};
    class Application {
    }
    CachingConfiguration(declared)(Application);
    declared.policies.user.ttl = 1;

    expect(cachingConfigurationOf(Application)!.policies!.user.ttl).toBe(60);
  });

  it("should answer undefined for a class without a declaration", () => {
    class Plain {
    }
    expect(cachingConfigurationOf(Plain)).toBeUndefined();
  });
});

describe("mergeCachingConfiguration", () => {

  it("should win per key and merge one level deep", () => {
    const merged = mergeCachingConfiguration(
      {stores: {primary: {type: "memory"}}, policies: {user: {ttl: 60}, feed: {ttl: 5}}},
      {policies: {user: {ttl: 1}}}
    );

    expect(merged.stores!.primary.type).toBe("memory");
    expect(merged.policies!.user.ttl).toBe(1);
    expect(merged.policies!.feed.ttl).toBe(5);
  });

  it("should answer an empty object for two empty inputs", () => {
    expect(mergeCachingConfiguration()).toEqual({stores: {}, policies: {}});
  });

  it("should keep a scalar override", () => {
    expect(mergeCachingConfiguration({namespace: "a"}, {namespace: "b"}).namespace).toBe("b");
  });

  it("should override one store by name and keep the others", () => {
    const merged = mergeCachingConfiguration(
      {stores: {primary: {type: "redis", url: "redis://a"}, backup: {type: "memory"}}},
      {stores: {primary: {type: "memory"}}}
    );

    /**
     * What lets a test point one policy at a memory store without redeclaring the application, and
     * what keeps a secondary store reachable when only the primary is overridden.
     */
    expect(merged.stores!.primary.type).toBe("memory");
    expect(merged.stores!.backup.type).toBe("memory");
  });
});

describe("declaration to hub", () => {

  it("should publish one hub with the declared policies", async () => {
    @Injectable()
    class Service {
      @Cached("user", {key: ([id]) => id})
      async find(id: string): Promise<string> {
        return `v:${id}`;
      }
    }

    @CachingConfiguration({
      stores: {primary: {type: "memory"}},
      policies: {user: {store: "primary", ttl: 30}}
    })
    @Module({providers: [Service], shared_providers: []})
    class Application {
    }

    const injector = await ModuleInjector.createAndResolve(Application, []);

    expect(injector.getSharedInjector()!.get(CacheHub)).toBeInstanceOf(CacheHub);
    expect(injector.getSharedInjector()!.get(CacheHub).policyOf("user").ttl).toBe(30);
  });

  it("should let a decorator name a policy the declaration does not", async () => {
    /** the policy is declared nowhere, so the first call names it - that is what fails loudly */
    @CachingConfiguration({stores: {primary: {type: "memory"}}})
    @Module({providers: [], shared_providers: []})
    class Application {
    }

    const injector = await ModuleInjector.createAndResolve(Application, []);
    const hub: CacheHub = injector.getSharedInjector()!.get(CacheHub);

    await expect(hub.read("undeclared", {}, ["1"])).rejects.toThrow(/not declared/);
    expect(hub.policyOf().name).toBe("default");
  });
});
