import {Inject, Injectable, Injector} from "@typeix/di";
import {getMetadata} from "@typeix/metadata";
import {Module} from "./module";
import {ModuleInjector} from "./injector";
import {SyncModuleInjector} from "./sync-injector";
import {
  BOOTSTRAP_CONTRIBUTORS,
  addBootstrapContributors,
  getBootstrapContributors,
  interceptorsOf,
  isThenable,
  providersOf
} from "./bootstrap";
import {collectSharedProviders} from "./shared-providers";
import {walkModuleGraph} from "./module-graph";

describe("shared providers across the graph", () => {

  it("should resolve a shared provider declared by an imported module from every module", async () => {
    @Injectable()
    class Clock {
      now(): number {
        return 0;
      }
    }

    @Module({shared_providers: [Clock], providers: []})
    class ClockModule {
    }

    @Module({imports: [ClockModule], providers: []})
    class FeatureModule {
      @Inject(Clock) clock: Clock;
    }

    @Module({imports: [FeatureModule], providers: []})
    class AppModule {
      @Inject(Clock) clock: Clock;
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(AppModule, []);
    const root = injector.getInjector(AppModule);
    const feature = injector.getInjector(FeatureModule);
    const declared = injector.getInjector(ClockModule);

    expect(root.get(Clock)).toBeInstanceOf(Clock);
    expect(feature.get(Clock)).toBe(root.get(Clock));
    expect(declared.get(Clock)).toBe(root.get(Clock));
    expect(injector.get(FeatureModule).clock).toBe(root.get(Clock));
    expect(injector.getSharedInjector()!.get(Clock)).toBe(root.get(Clock));
  });

  it("should resolve a shared provider from a module that does not import it", async () => {
    /** the second reason a shared provider exists: two siblings never see each other's injectors */
    @Injectable()
    class Config {
      readonly value = "shared";
    }

    @Module({shared_providers: [Config], providers: []})
    class LeftModule {
    }

    @Module({providers: []})
    class RightModule {
    }

    @Module({imports: [LeftModule, RightModule], providers: []})
    class AppModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(AppModule, []);
    expect(injector.getInjector(RightModule)!.get(Config)).toBeInstanceOf(Config);
  });

  it("should refuse two modules declaring the same token differently", async () => {
    @Injectable()
    class Store {
    }

    @Injectable()
    class OtherStore {
    }

    @Module({shared_providers: [{provide: Store, useClass: OtherStore}], providers: []})
    class FirstModule {
    }

    @Module({shared_providers: [Store], providers: []})
    class SecondModule {
    }

    @Module({imports: [FirstModule, SecondModule], providers: []})
    class AppModule {
    }

    await expect(ModuleInjector.createAndResolve(AppModule, [])).rejects.toThrow(
      /Shared provider Store is declared in both FirstModule and SecondModule/
    );
  });

  it("should dedupe the identical declaration", () => {
    @Injectable()
    class Clock {
    }

    @Module({shared_providers: [Clock], providers: []})
    class FirstModule {
    }

    @Module({shared_providers: [Clock], providers: []})
    class SecondModule {
    }

    @Module({imports: [FirstModule, SecondModule], providers: []})
    class AppModule {
    }

    expect(collectSharedProviders(AppModule).length).toBe(1);
  });

  it("should keep a declaration over an explicit shared provider list", async () => {
    @Injectable()
    class Clock {
    }

    @Module({shared_providers: [Clock], providers: []})
    class AppModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(AppModule, [{
      provide: Clock,
      useValue: {explicit: true}
    }]);
    expect(injector.getSharedInjector()!.get(Clock)).toBeInstanceOf(Clock);
  });

  it("should resolve declarations on the sync injector too", () => {
    @Injectable()
    class Config {
    }

    @Module({shared_providers: [Config], providers: []})
    class FeatureModule {
    }

    @Module({imports: [FeatureModule], providers: []})
    class AppModule {
    }

    const injector = SyncModuleInjector.createAndResolve(AppModule, []);
    expect(injector.getInjector(FeatureModule)!.get(Config)).toBeInstanceOf(Config);
    expect(injector.getSharedInjector()!.get(Config)).toBeInstanceOf(Config);
  });
});

describe("bootstrap helpers", () => {

  it("should read providers and interceptors from any contribution form", () => {
    class Entry {
    }
    expect(providersOf(undefined)).toEqual([]);
    expect(providersOf(null)).toEqual([]);
    expect(providersOf([Entry])).toEqual([Entry]);
    expect(providersOf({providers: [Entry]})).toEqual([Entry]);
    expect(providersOf({})).toEqual([]);
    expect(interceptorsOf(undefined)).toEqual([]);
    expect(interceptorsOf([Entry])).toEqual([]);
    expect(interceptorsOf({interceptors: [Entry]})).toEqual([Entry]);
    expect(interceptorsOf({})).toEqual([]);
  });

  it("should detect a thenable", () => {
    expect(isThenable(undefined)).toBe(false);
    expect(isThenable(null)).toBe(false);
    expect(isThenable(1)).toBe(false);
    expect(isThenable({})).toBe(false);
    expect(isThenable(Promise.resolve(1))).toBe(true);
  });

  it("should ignore a class that is not a module", () => {
    class Plain {
    }
    expect(collectSharedProviders(Plain)).toEqual([]);
    expect(walkModuleGraph(Plain, () => {
      throw new Error("a class without @Module must not be visited");
    })).toBeUndefined();
  });

  it("should ignore an import that is not a class", () => {
    @Module({imports: ["token" as any], providers: []})
    class AppModule {
    }
    expect(collectSharedProviders(AppModule)).toEqual([]);
  });

  it("should build an explicit shared provider list without a module class", async () => {
    const injector: ModuleInjector = new ModuleInjector();
    await injector.createAndResolveSharedProviders([{provide: "flag", useValue: true}]);
    expect(injector.getSharedInjector()!.get("flag")).toBe(true);
  });

  it("should do nothing without a shared injector", async () => {
    class AppModule {
    }
    await expect(new ModuleInjector().runBootstrapPhase("before-graph", AppModule)).resolves.toBeUndefined();
    expect(() => new SyncModuleInjector().runBootstrapPhase("before-graph", AppModule)).not.toThrow();
  });

  it("should do nothing without a module class", async () => {
    @Module({providers: []})
    class AppModule {
    }
    const injector: ModuleInjector = new ModuleInjector();
    await injector.createAndResolveSharedProviders([], AppModule);
    await injector.runBootstrapPhase("after-graph", undefined);
    new SyncModuleInjector().runBootstrapPhase("after-graph", undefined);
    expect(injector.getBootstrapContributions()).toEqual({providers: [], interceptors: []});
  });
});

describe("bootstrap contributors", () => {

  it("should run both phases in order", async () => {
    @Injectable()
    class Configured {
      constructor(readonly phase: string) {
      }
    }

    @Module({providers: []})
    class AppModule {
    }

    const phases: Array<string> = [];
    let afterContext: any;
    addBootstrapContributors(AppModule, {
      before: [
        context => {
          phases.push(context.phase);
          expect(context.moduleInjector).toBeUndefined();
          expect(context.injector).toBeUndefined();
          expect(context.shared).toBeDefined();
          expect(context.isSync).toBe(false);
          return [{provide: Configured, useFactory: () => new Configured(context.phase)}];
        }
      ],
      after: [
        context => {
          phases.push(context.phase);
          afterContext = context;
          return {providers: [], interceptors: [{provide: "guard", useValue: true}]};
        }
      ]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(AppModule, []);

    expect(phases).toEqual(["before-graph", "after-graph"]);
    expect(injector.getSharedInjector()!.get(Configured).phase).toBe("before-graph");
    expect(afterContext.moduleInjector).toBe(injector);
    expect(afterContext.injector).toBe(injector.getInjector(AppModule));
    expect(afterContext.rootClass).toBe(AppModule);
    expect(injector.getBootstrapContributions().interceptors).toEqual([{provide: "guard", useValue: true}]);
  });

  it("should hand the server configuration to a contributor", async () => {
    @Module({providers: []})
    class AppModule {
    }
    let seen: any;
    addBootstrapContributors(AppModule, {
      before: [context => {
        seen = context.config;
      }]
    });
    await ModuleInjector.createAndResolve(AppModule, [], [], {config: {isMockServer: true}});
    expect(seen).toEqual({isMockServer: true});
  });

  it("should run a contributor declared by an imported module", async () => {
    @Module({providers: []})
    class LibraryModule {
    }

    @Module({imports: [LibraryModule], providers: []})
    class AppModule {
    }

    let ran = false;
    addBootstrapContributors(LibraryModule, {
      before: [() => {
        ran = true;
      }]
    });

    await ModuleInjector.createAndResolve(AppModule, []);
    expect(ran).toBe(true);
  });

  it("should let the root module own a token two modules contribute", async () => {
    @Injectable()
    class Engine {
    }

    @Module({providers: []})
    class LibraryModule {
    }

    @Module({imports: [LibraryModule], providers: []})
    class AppModule {
    }

    addBootstrapContributors(LibraryModule, {
      before: [() => [{provide: Engine, useValue: {owner: "library"}}]]
    });
    addBootstrapContributors(AppModule, {
      before: [() => [{provide: Engine, useValue: {owner: "application"}}]]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(AppModule, []);
    expect(injector.getSharedInjector()!.get(Engine)).toEqual({owner: "application"});
  });

  it("should not let a contribution replace a declaration", async () => {
    @Injectable()
    class Engine {
    }

    @Module({shared_providers: [{provide: Engine, useValue: {owner: "declared"}}], providers: []})
    class AppModule {
    }

    addBootstrapContributors(AppModule, {
      before: [() => [{provide: Engine, useValue: {owner: "contributed"}}]]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(AppModule, []);
    expect(injector.getSharedInjector()!.get(Engine)).toEqual({owner: "declared"});
  });

  it("should let an after-graph contributor read the built graph", async () => {
    @Injectable()
    class Tool {
    }

    @Module({providers: [Tool]})
    class FeatureModule {
    }

    @Module({imports: [FeatureModule], providers: []})
    class AppModule {
    }

    addBootstrapContributors(AppModule, {
      after: [context => {
        const modules = [...context.moduleInjector.getAllMetadata().keys()];
        return [{provide: "modules", useValue: modules}];
      }]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(AppModule, []);
    expect(injector.getSharedInjector()!.get("modules")).toEqual([FeatureModule, AppModule]);
  });

  it("should refuse a promise from a contributor on the sync injector", () => {
    @Module({providers: []})
    class AppModule {
    }
    addBootstrapContributors(AppModule, {
      before: [async () => []]
    });
    expect(() => SyncModuleInjector.createAndResolve(AppModule, [])).toThrow(/returned a Promise/);
  });

  it("should run contributors on the sync injector", () => {
    @Injectable()
    class Engine {
    }

    @Module({providers: []})
    class AppModule {
    }

    addBootstrapContributors(AppModule, {
      after: [context => {
        expect(context.isSync).toBe(true);
        return {
          providers: [{provide: Engine, useFactory: () => new Engine()}],
          interceptors: [{provide: "guard", useValue: true}]
        };
      }]
    });

    const injector = SyncModuleInjector.createAndResolve(AppModule, []);
    expect(injector.getSharedInjector()!.get(Engine)).toBeInstanceOf(Engine);
    expect(injector.getBootstrapContributions().interceptors).toEqual([{provide: "guard", useValue: true}]);
  });

  it("should accumulate contributors of one class", () => {
    class Target {
    }
    addBootstrapContributors(Target, {before: [() => undefined]});
    addBootstrapContributors(Target, {after: [() => undefined]});
    expect(getBootstrapContributors(Target, "before-graph").length).toBe(1);
    expect(getBootstrapContributors(Target, "after-graph").length).toBe(1);
    expect(getMetadata(BOOTSTRAP_CONTRIBUTORS, Target)).toEqual({
      before: [expect.any(Function)],
      after: [expect.any(Function)]
    });
  });

  it("should expose the shared injector before the graph is built", async () => {
    @Injectable()
    class Config {
    }

    @Module({shared_providers: [Config], providers: []})
    class AppModule {
    }

    const injector: ModuleInjector = new ModuleInjector();
    expect(injector.getSharedInjector()).toBeUndefined();
    await injector.createAndResolveSharedProviders([], AppModule);
    expect(injector.getSharedInjector()).toBeInstanceOf(Injector);
  });

  it("should let an overriding contribution resolve what the graph already provides", async () => {
    @Injectable()
    class Dependency {
      readonly value = 1;
    }

    @Injectable()
    class Engine {
      constructor(readonly dependency: Dependency) {
      }
    }

    @Module({providers: []})
    class LibraryModule {
    }

    @Module({imports: [LibraryModule], providers: []})
    class AppModule {
    }

    addBootstrapContributors(LibraryModule, {
      before: [() => [{provide: Engine, useFactory: () => new Engine(new Dependency())}]]
    });
    addBootstrapContributors(AppModule, {
      before: [() => [{
        provide: Engine,
        providers: [Dependency],
        useFactory: (dependency: Dependency) => new Engine(dependency)
      }]]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(AppModule, []);
    const engine: Engine = injector.getSharedInjector()!.get(Engine);
    expect(engine).toBeInstanceOf(Engine);
    expect(engine.dependency).toBeInstanceOf(Dependency);
  });
});
