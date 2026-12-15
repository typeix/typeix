import {Inject, Injectable, Injector} from "@typeix/di";
import {getClassMetadata} from "@typeix/metadata";
import {Module} from "./module";
import {ModuleInjector} from "./injector";
import {SyncModuleInjector} from "./sync-injector";
import {IModuleMetadata} from "./imodule";

/**
 * Bootstrap behaviour of the module graph: what is created, in which order, and what happens when
 * the graph cannot be built.
 *
 * Every case runs on both injectors where the semantics are supposed to match, because the two
 * implementations are separate code paths and a divergence is invisible until an application boots
 * with `useSyncInjector`.
 */

/** Append to an import list without rewriting the declaration */
function importInto(target: Function, moduleClass: any): void {
  const metadata: IModuleMetadata = getClassMetadata(Module, target)?.args;
  metadata.imports = [...(metadata.imports ?? []), moduleClass];
}

describe("bootstrap order", () => {

  it("should instantiate dependencies before the module that imports them", async () => {
    const order: Array<string> = [];
    @Injectable()
    class Leaves {
    }
    @Module({providers: [Leaves]})
    class DeepModule {
      constructor() {
        order.push("deep");
      }
    }
    @Module({imports: [DeepModule], providers: []})
    class MiddleModule {
      constructor() {
        order.push("middle");
      }
    }
    @Module({imports: [MiddleModule], providers: []})
    class ApplicationModule {
      constructor() {
        order.push("application");
      }
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(order).toEqual(["deep", "middle", "application"]);
    /** `getAllMetadata` keeps the same order, dependencies first */
    expect([...injector.getAllMetadata().keys()]).toEqual([DeepModule, MiddleModule, ApplicationModule]);
  });

  it("should keep the same order on the sync injector", () => {
    const order: Array<string> = [];
    @Injectable()
    class Leaves {
    }
    @Module({providers: [Leaves]})
    class DeepModule {
      constructor() {
        order.push("deep");
      }
    }
    @Module({imports: [DeepModule], providers: []})
    class ApplicationModule {
      constructor() {
        order.push("application");
      }
    }

    SyncModuleInjector.createAndResolve(ApplicationModule, []);

    expect(order).toEqual(["deep", "application"]);
  });

  it("should initialize a diamond dependency exactly once", async () => {
    let created = 0;
    @Injectable()
    class SharedService {
      constructor() {
        created++;
      }
    }
    @Module({providers: [SharedService], exports: [SharedService]})
    class LeafModule {
    }
    @Module({imports: [LeafModule], providers: []})
    class LeftModule {
    }
    @Module({imports: [LeafModule], providers: []})
    class RightModule {
    }
    @Module({imports: [LeftModule, RightModule], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(created).toBe(1);
    expect(injector.get(LeafModule)).toBe(injector.get(LeafModule));
    expect(injector.getInjector(LeftModule)!.get(SharedService))
      .toBe(injector.getInjector(RightModule)!.get(SharedService));
  });

  it("should initialize a diamond dependency once on the sync injector", () => {
    let created = 0;
    @Injectable()
    class SharedService {
      constructor() {
        created++;
      }
    }
    @Module({providers: [SharedService]})
    class LeafModule {
    }
    @Module({imports: [LeafModule], providers: []})
    class LeftModule {
    }
    @Module({imports: [LeafModule], providers: []})
    class RightModule {
    }
    @Module({imports: [LeftModule, RightModule], providers: []})
    class ApplicationModule {
    }

    SyncModuleInjector.createAndResolve(ApplicationModule, []);

    expect(created).toBe(1);
  });

  it("should initialize a module listed twice in one import list once", async () => {
    let created = 0;
    @Injectable()
    class Service {
      constructor() {
        created++;
      }
    }
    @Module({providers: [Service]})
    class RepeatedModule {
    }
    @Module({imports: [RepeatedModule, RepeatedModule], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(created).toBe(1);
    expect(injector.has(RepeatedModule)).toBe(true);
    expect(injector.get(RepeatedModule)).toBeInstanceOf(RepeatedModule);
  });

  it("should inject a shared provider into the module class being created", async () => {
    /** "module initialization at bootstrap": a module class is a consumer like any other */
    @Injectable()
    class Config {
      readonly environment = "test";
    }
    @Module({shared_providers: [Config], providers: []})
    class ConfigModule {
    }
    @Module({imports: [ConfigModule], providers: []})
    class ApplicationModule {
      @Inject(Config) config: Config;
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.get(ApplicationModule).config).toBeInstanceOf(Config);
    expect(injector.get(ApplicationModule).config.environment).toBe("test");
  });

  it("should accept a module token and share one shared injector", async () => {
    @Injectable()
    class Service {
    }
    @Module({shared_providers: [Service], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    /** every module injector descends from the same shared injector */
    expect(injector.getInjector(ApplicationModule)!.getParent()).toBe(injector.getSharedInjector());
  });
});

describe("bootstrap failures", () => {

  it("should refuse an import cycle instead of exhausting the stack", async () => {
    @Module({providers: []})
    class FirstModule {
    }
    @Module({imports: [FirstModule], providers: []})
    class SecondModule {
    }
    importInto(FirstModule, SecondModule);

    await expect(ModuleInjector.createAndResolve(FirstModule, []))
      .rejects.toThrow(/Circular module import: FirstModule -> SecondModule -> FirstModule/);
  });

  it("should refuse a module importing itself", async () => {
    @Module({providers: []})
    class SelfModule {
    }
    importInto(SelfModule, SelfModule);

    await expect(ModuleInjector.createAndResolve(SelfModule, []))
      .rejects.toThrow(/Circular module import: SelfModule -> SelfModule/);
  });

  it("should refuse an import cycle on the sync injector", () => {
    @Module({providers: []})
    class FirstModule {
    }
    @Module({imports: [FirstModule], providers: []})
    class SecondModule {
    }
    importInto(FirstModule, SecondModule);

    expect(() => SyncModuleInjector.createAndResolve(FirstModule, []))
      .toThrow(/Circular module import: FirstModule -> SecondModule -> FirstModule/);
  });

  it("should keep the walk clean after a cycle failure", async () => {
    /** a failed boot must not poison the next attempt with a half registered graph */
    @Module({providers: []})
    class FirstModule {
    }
    @Module({imports: [FirstModule], providers: []})
    class SecondModule {
    }
    importInto(FirstModule, SecondModule);

    await expect(ModuleInjector.createAndResolve(FirstModule, [])).rejects.toThrow(/Circular/);
    await expect(ModuleInjector.createAndResolve(FirstModule, [])).rejects.toThrow(/Circular/);
  });

  it("should refuse an import that is not a class", async () => {
    @Module({imports: [] as any, providers: []})
    class ApplicationModule {
    }
    getClassMetadata(Module, ApplicationModule).args.imports = ["@typeix:not-a-module"];

    await expect(ModuleInjector.createAndResolve(ApplicationModule, []))
      .rejects.toThrow(/not a class.*decorated with @Module/);
  });

  it("should refuse an import without @Module metadata", async () => {
    class PlainClass {
      constructor() {
        throw new Error("must never be created");
      }
    }
    @Module({imports: [PlainClass], providers: []})
    class ApplicationModule {
    }

    await expect(ModuleInjector.createAndResolve(ApplicationModule, []))
      .rejects.toThrow(/Module PlainClass is not decorated with @Module/);
  });

  it("should refuse a root module without @Module metadata", async () => {
    class PlainClass {
    }

    await expect(ModuleInjector.createAndResolve(PlainClass as any, []))
      .rejects.toThrow(/Module PlainClass is not decorated with @Module/);
  });

  it("should refuse a root token that is not a class", async () => {
    await expect(ModuleInjector.createAndResolve("token" as any, []))
      .rejects.toThrow(/Module token is not a class/);
  });

  it("should refuse a symbol import", async () => {
    const token = Symbol("not-a-module");
    @Module({imports: [], providers: []})
    class ApplicationModule {
    }
    getClassMetadata(Module, ApplicationModule).args.imports = [token];

    await expect(ModuleInjector.createAndResolve(ApplicationModule, []))
      .rejects.toThrow(/Module Symbol\(not-a-module\) is not a class/);
  });

  it("should refuse an undefined root module", async () => {
    await expect(ModuleInjector.createAndResolve(undefined as any, []))
      .rejects.toThrow(/Module undefined is not a class/);
  });

  it("should name a non module token asked of the registry", async () => {
    @Module({providers: []})
    class ApplicationModule {
    }
    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(() => injector.get("not-a-module" as any)).toThrow(/Module not-a-module is not initialized/);
    expect(() => injector.get(undefined as any)).toThrow(/Module undefined is not initialized/);
  });

  it("should tolerate metadata without an import list", async () => {
    /** `imports` is optional in `IModuleMetadata`, so the walk may meet it as `undefined` */
    @Module({providers: []})
    class FeatureModule {
    }
    @Module({imports: [FeatureModule], providers: []})
    class ApplicationModule {
    }
    getClassMetadata(Module, FeatureModule).args.imports = undefined;

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.has(FeatureModule)).toBe(true);
  });

  it("should refuse the same module twice", async () => {
    @Module({providers: []})
    class ApplicationModule {
    }
    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    await expect(injector.createAndResolve(ApplicationModule, injector.getSharedInjector()!))
      .rejects.toThrow(/Module ApplicationModule is already initialized/);
  });

  it("should refuse the same module twice on the sync injector", () => {
    @Module({providers: []})
    class ApplicationModule {
    }
    const injector = SyncModuleInjector.createAndResolve(ApplicationModule, []);

    expect(() => injector.createAndResolve(ApplicationModule, injector.getSharedInjector()!))
      .toThrow(/Module ApplicationModule is already initialized/);
  });

  it("should report the reasons of an invalid import on the sync injector too", () => {
    class PlainClass {
    }
    @Module({imports: [PlainClass], providers: []})
    class ApplicationModule {
    }

    expect(() => SyncModuleInjector.createAndResolve(ApplicationModule, []))
      .toThrow(/Module PlainClass is not decorated with @Module/);
  });
});

describe("mutable keys", () => {

  it("should allow a provider in a mutable key to be replaced", async () => {
    @Injectable()
    class Value {
      readonly origin = "injector";
    }
    @Module({providers: [Value]})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, [], [Value]);
    const moduleInjector: Injector = injector.getInjector(ApplicationModule);
    const replacement = {origin: "replacement"};

    moduleInjector.set(Value, replacement);

    expect(moduleInjector.get(Value)).toBe(replacement);
  });

  it("should refuse to replace a provider that is not mutable", async () => {
    @Injectable()
    class Value {
    }
    @Module({providers: [Value]})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);
    const moduleInjector: Injector = injector.getInjector(ApplicationModule);

    expect(() => moduleInjector.set(Value, {})).toThrow(/is already defined in injector/);
  });

  it("should forward mutable keys to every module injector", async () => {
    @Injectable()
    class Value {
    }
    @Module({providers: [Value]})
    class FeatureModule {
    }
    @Module({imports: [FeatureModule], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, [], [Value]);

    expect(() => injector.getInjector(FeatureModule)!.set(Value, {})).not.toThrow();
    expect(() => injector.getInjector(ApplicationModule)!.set(Value, {})).not.toThrow();
  });

  it("should honor mutable keys on the sync injector", () => {
    @Injectable()
    class Value {
    }
    @Module({providers: [Value]})
    class ApplicationModule {
    }

    const injector = SyncModuleInjector.createAndResolve(ApplicationModule, [], [Value]);
    const replacement = {origin: "replacement"};

    injector.getInjector(ApplicationModule)!.set(Value, replacement);

    expect(injector.getInjector(ApplicationModule)!.get(Value)).toBe(replacement);
  });
});

describe("module registry lifecycle", () => {

  it("should remove and re-initialize a module", async () => {
    @Injectable()
    class Service {
    }
    @Module({providers: [Service]})
    class FeatureModule {
    }
    @Module({imports: [FeatureModule], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);
    const first = injector.get(FeatureModule);

    expect(injector.remove(FeatureModule)).toBe(true);
    expect(injector.has(FeatureModule)).toBe(false);

    await injector.createAndResolve(FeatureModule, injector.getSharedInjector()!);

    expect(injector.has(FeatureModule)).toBe(true);
    expect(injector.get(FeatureModule)).not.toBe(first);
  });

  it("should expose a module instance and its injector consistently", async () => {
    @Injectable()
    class Service {
    }
    @Module({providers: [Service]})
    class FeatureModule {
      @Inject(Service) service: Service;
    }
    @Module({imports: [FeatureModule], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);
    const feature = injector.get(FeatureModule);
    const featureInjector = injector.getInjector(FeatureModule);

    expect(feature.service).toBe(featureInjector.get(Service));
    expect(featureInjector.get(FeatureModule)).toBe(feature);
    expect(injector.getInjector("unknown" as any)).toBeUndefined();
    expect(injector.has("unknown" as any)).toBe(false);
  });

  it("should destroy the injector of a removed module", async () => {
    @Injectable()
    class Service {
    }
    @Module({providers: [Service]})
    class FeatureModule {
    }
    @Module({imports: [FeatureModule], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);
    const featureInjector: Injector = injector.getInjector(FeatureModule);

    injector.remove(FeatureModule);

    expect(() => featureInjector.get(Service)).toThrow(/No provider/);
  });

  it("should keep the metadata of a removed module out of the registry", async () => {
    @Module({providers: []})
    class FeatureModule {
    }
    @Module({imports: [FeatureModule], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);
    expect(injector.getAllMetadata().has(FeatureModule)).toBe(true);

    injector.remove(FeatureModule);

    expect(injector.getAllMetadata().has(FeatureModule)).toBe(false);
    expect(injector.getAllMetadata().has(ApplicationModule)).toBe(true);
  });
});
