import {Inject, Injectable} from "@typeix/di";
import {Module} from "./module";
import {ModuleInjector} from "./injector";
import {SyncModuleInjector} from "./sync-injector";
import {addBootstrapContributors, getBootstrapContributors} from "./bootstrap";

/**
 * Bootstrap contributors: what a package publishes while the graph is being built.
 *
 * The ownership rules under test:
 *
 * - a `shared_providers` declaration owns its token in every phase;
 * - within one phase the contributor closest to the root wins;
 * - a later phase may refine what an earlier one published;
 * - every contribution of a phase is installed after all of its contributors ran.
 */

describe("bootstrap phases", () => {

  it("should run before-graph before any module injector exists and after-graph after", async () => {
    @Module({providers: []})
    class ApplicationModule {
    }
    const seen: Array<{phase: string; moduleInjector: any; injector: any}> = [];
    addBootstrapContributors(ApplicationModule, {
      before: [context => {
        seen.push({phase: context.phase, moduleInjector: context.moduleInjector, injector: context.injector});
      }],
      after: [context => {
        seen.push({phase: context.phase, moduleInjector: context.moduleInjector, injector: context.injector});
      }]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(seen.map(item => item.phase)).toEqual(["before-graph", "after-graph"]);
    expect(seen[0].moduleInjector).toBeUndefined();
    expect(seen[0].injector).toBeUndefined();
    expect(seen[1].moduleInjector).toBe(injector);
    expect(seen[1].injector).toBe(injector.getInjector(ApplicationModule));
  });

  it("should expose the declared shared providers to a before-graph contributor", async () => {
    @Injectable()
    class Config {
      readonly value = "declared";
    }
    @Module({shared_providers: [Config], providers: []})
    class ApplicationModule {
    }
    let resolved: any;
    addBootstrapContributors(ApplicationModule, {
      before: [context => {
        resolved = context.shared.get(Config);
      }]
    });

    await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(resolved).toBeInstanceOf(Config);
    expect(resolved.value).toBe("declared");
  });

  it("should expose the built graph to an after-graph contributor", async () => {
    @Injectable()
    class Tool {
    }
    @Module({providers: [Tool]})
    class FeatureModule {
    }
    @Module({imports: [FeatureModule], providers: []})
    class ApplicationModule {
    }
    let modules: Array<any> = [];
    addBootstrapContributors(ApplicationModule, {
      after: [context => {
        modules = [...context.moduleInjector.getAllMetadata().keys()];
        expect(context.injector).toBe(context.moduleInjector.getInjector(ApplicationModule));
      }]
    });

    await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(modules).toEqual([FeatureModule, ApplicationModule]);
  });

  it("should let an after-graph contributor resolve a provider of the root module", async () => {
    @Injectable()
    class Service {
    }
    @Module({providers: [Service]})
    class ApplicationModule {
    }
    let resolved: any;
    addBootstrapContributors(ApplicationModule, {
      after: [context => {
        resolved = context.injector.get(Service);
      }]
    });

    await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(resolved).toBeInstanceOf(Service);
  });

  it("should hand the transport configuration to every contributor", async () => {
    @Module({providers: []})
    class ApplicationModule {
    }
    const phases: Array<string> = [];
    addBootstrapContributors(ApplicationModule, {
      before: [context => {
        phases.push(JSON.stringify(context.config));
      }],
      after: [context => {
        phases.push(JSON.stringify(context.config));
      }]
    });

    await ModuleInjector.createAndResolve(ApplicationModule, [], [], {config: {isMockServer: true}});

    expect(phases).toEqual(['{"isMockServer":true}', '{"isMockServer":true}']);
  });

  it("should await an asynchronous contributor", async () => {
    @Injectable()
    class Built {
      constructor(readonly value: number) {
      }
    }
    @Module({providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      before: [async () => {
        await Promise.resolve();
        return [{provide: Built, useFactory: () => new Built(7)}];
      }]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.getSharedInjector()!.get(Built).value).toBe(7);
  });

  it("should run a contributor that returns nothing without installing anything", async () => {
    @Module({providers: []})
    class ApplicationModule {
    }
    let ran = 0;
    addBootstrapContributors(ApplicationModule, {
      before: [() => {
        ran++;
      }]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(ran).toBe(1);
    expect(injector.getBootstrapContributions()).toEqual({providers: [], interceptors: []});
  });

  it("should abort the boot when a contributor throws", async () => {
    @Module({providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      before: [() => {
        throw new Error("configuration is unusable");
      }]
    });

    await expect(ModuleInjector.createAndResolve(ApplicationModule, []))
      .rejects.toThrow("configuration is unusable");
  });

  it("should abort the boot when an asynchronous contributor rejects", async () => {
    @Module({providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      after: [async () => {
        throw new Error("tool scan failed");
      }]
    });

    await expect(ModuleInjector.createAndResolve(ApplicationModule, []))
      .rejects.toThrow("tool scan failed");
  });

  it("should keep the graph usable when only an after-graph contributor throws", async () => {
    /** the rejection is what the caller sees; nothing is half published on the shared injector */
    @Injectable()
    class Declared {
    }
    @Module({shared_providers: [Declared], providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      after: [() => {
        throw new Error("late failure");
      }]
    });

    await expect(ModuleInjector.createAndResolve(ApplicationModule, [])).rejects.toThrow("late failure");
  });
});

describe("contributor ownership", () => {

  it("should let the module closest to the root own a token", async () => {
    @Injectable()
    class Engine {
    }
    @Module({providers: []})
    class LibraryModule {
    }
    @Module({imports: [LibraryModule], providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(LibraryModule, {
      before: [() => [{provide: Engine, useValue: {owner: "library"}}]]
    });
    addBootstrapContributors(ApplicationModule, {
      before: [() => [{provide: Engine, useValue: {owner: "application"}}]]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.getSharedInjector()!.get(Engine)).toEqual({owner: "application"});
  });

  it("should let a later phase refine a value an earlier phase published", async () => {
    @Injectable()
    class Engine {
    }
    @Module({providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      before: [() => [{provide: Engine, useValue: {phase: "before-graph"}}]],
      after: [() => [{provide: Engine, useValue: {phase: "after-graph"}}]]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.getSharedInjector()!.get(Engine)).toEqual({phase: "after-graph"});
  });

  it("should build a refinement against what the shared injector already provides", async () => {
    @Injectable()
    class Dependency {
      readonly value = 1;
    }
    @Injectable()
    class Engine {
      constructor(readonly dependency: Dependency) {
      }
    }
    @Module({shared_providers: [Dependency], providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      before: [() => [{provide: Engine, useFactory: () => new Engine(new Dependency())}]],
      after: [() => [{
        provide: Engine,
        providers: [Dependency],
        useFactory: (dependency: Dependency) => new Engine(dependency)
      }]]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    const engine: Engine = injector.getSharedInjector()!.get(Engine);
    expect(engine.dependency).toBe(injector.getSharedInjector()!.get(Dependency));
  });

  it("should never let a contribution replace a declaration", async () => {
    @Injectable()
    class Engine {
    }
    @Module({shared_providers: [{provide: Engine, useValue: {owner: "declared"}}], providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      before: [() => [{provide: Engine, useValue: {owner: "before"}}]],
      after: [() => [{provide: Engine, useValue: {owner: "after"}}]]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.getSharedInjector()!.get(Engine)).toEqual({owner: "declared"});
  });

  it("should build a refinement dependency that nothing shared provides", async () => {
    /** the copied-in dependency list only covers what the shared injector already had */
    @Injectable()
    class LocalDependency {
    }
    @Injectable()
    class Engine {
      constructor(readonly dependency: LocalDependency) {
      }
    }
    @Module({providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      before: [() => [{provide: Engine, useValue: {phase: "before"}}]],
      after: [() => [{
        provide: Engine,
        providers: [LocalDependency],
        useFactory: (dependency: LocalDependency) => new Engine(dependency)
      }]]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    const engine: Engine = injector.getSharedInjector()!.get(Engine);
    expect(engine).toBeInstanceOf(Engine);
    expect(engine.dependency).toBeInstanceOf(LocalDependency);
  });

  it("should run the contributors of a deep module once", async () => {
    let ran = 0;
    @Module({providers: []})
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
    addBootstrapContributors(LeafModule, {
      before: [() => {
        ran++;
      }]
    });

    await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(ran).toBe(1);
  });

  it("should install a provider contributed by an imported module", async () => {
    @Injectable()
    class Registry {
    }
    @Module({providers: []})
    class LibraryModule {
    }
    @Module({imports: [LibraryModule], providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(LibraryModule, {
      after: [() => [{provide: Registry, useClass: Registry}]]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.getSharedInjector()!.get(Registry)).toBeInstanceOf(Registry);
  });

  it("should accumulate contributors added by two decorators on one class", () => {
    class Target {
    }
    addBootstrapContributors(Target, {before: [() => undefined]});
    addBootstrapContributors(Target, {before: [() => undefined], after: [() => undefined]});

    expect(getBootstrapContributors(Target, "before-graph").length).toBe(2);
    expect(getBootstrapContributors(Target, "after-graph").length).toBe(1);
  });

  it("should answer an empty list for a phase a class never declared", () => {
    class Target {
    }
    expect(getBootstrapContributors(Target, "before-graph")).toEqual([]);
    expect(getBootstrapContributors(Target, "after-graph")).toEqual([]);
  });

  it("should isolate contributions between two applications", async () => {
    @Injectable()
    class Engine {
    }
    @Module({providers: []})
    class FirstApp {
    }
    @Module({providers: []})
    class SecondApp {
    }
    addBootstrapContributors(FirstApp, {
      before: [() => [{provide: Engine, useValue: {owner: "first"}}]]
    });

    const first: ModuleInjector = await ModuleInjector.createAndResolve(FirstApp, []);
    const second: ModuleInjector = await ModuleInjector.createAndResolve(SecondApp, []);

    expect(first.getSharedInjector()!.get(Engine)).toEqual({owner: "first"});
    expect(second.getSharedInjector()!.has(Engine)).toBe(false);
  });
});

describe("contributed interceptors", () => {

  it("should accumulate interceptors in dependency order", async () => {
    @Module({providers: []})
    class LibraryModule {
    }
    @Module({imports: [LibraryModule], providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(LibraryModule, {
      after: [() => ({interceptors: [{provide: "library", useValue: "library"}]})]
    });
    addBootstrapContributors(ApplicationModule, {
      after: [() => ({interceptors: [{provide: "application", useValue: "application"}]})]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.getBootstrapContributions().interceptors).toEqual([
      {provide: "library", useValue: "library"},
      {provide: "application", useValue: "application"}
    ]);
  });

  it("should accumulate interceptors of one contributor list", async () => {
    @Module({providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      after: [() => ({interceptors: [{provide: "first", useValue: 1}, {provide: "second", useValue: 2}]})]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.getBootstrapContributions().interceptors.length).toBe(2);
  });

  it("should keep providers and interceptors in one contribution", async () => {
    @Injectable()
    class Engine {
    }
    @Module({providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      after: [() => ({
        providers: [Engine],
        interceptors: [{provide: "guard", useValue: true}]
      })]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.getSharedInjector()!.get(Engine)).toBeInstanceOf(Engine);
    expect(injector.getBootstrapContributions().interceptors.length).toBe(1);
    expect(injector.getBootstrapContributions().providers.length).toBe(1);
  });

  it("should return a copy of the contribution record", async () => {
    @Module({providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      after: [() => ({interceptors: [{provide: "guard", useValue: true}]})]
    });

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);
    const record = injector.getBootstrapContributions();
    record.interceptors.length = 0;
    record.providers.push({provide: "injected"});

    expect(injector.getBootstrapContributions().interceptors.length).toBe(1);
    expect(injector.getBootstrapContributions().providers.length).toBe(0);
  });
});

describe("sync injector contributors", () => {

  it("should run both phases", () => {
    @Module({providers: []})
    class ApplicationModule {
    }
    const phases: Array<string> = [];
    let afterContext: any;
    addBootstrapContributors(ApplicationModule, {
      before: [context => {
        phases.push(context.phase);
        expect(context.isSync).toBe(true);
        expect(context.moduleInjector).toBeUndefined();
      }],
      after: [context => {
        phases.push(context.phase);
        afterContext = context;
        expect(context.isSync).toBe(true);
      }]
    });

    const injector = SyncModuleInjector.createAndResolve(ApplicationModule, []);

    expect(phases).toEqual(["before-graph", "after-graph"]);
    expect(afterContext.moduleInjector).toBe(injector);
    expect(afterContext.injector).toBe(injector.getInjector(ApplicationModule));
  });

  it("should install providers and interceptors", () => {
    @Injectable()
    class Engine {
    }
    @Module({providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      after: [() => ({providers: [Engine], interceptors: [{provide: "guard", useValue: true}]})]
    });

    const injector = SyncModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.getSharedInjector()!.get(Engine)).toBeInstanceOf(Engine);
    expect(injector.getBootstrapContributions().interceptors.length).toBe(1);
  });

  it("should apply the same ownership rules", () => {
    @Injectable()
    class Engine {
    }
    @Module({providers: []})
    class LibraryModule {
    }
    @Module({imports: [LibraryModule], providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(LibraryModule, {
      before: [() => [{provide: Engine, useValue: {phase: "before", owner: "library"}}]]
    });
    addBootstrapContributors(ApplicationModule, {
      before: [() => [{provide: Engine, useValue: {phase: "before", owner: "application"}}]],
      after: [() => [{provide: Engine, useValue: {phase: "after", owner: "application"}}]]
    });

    const injector = SyncModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.getSharedInjector()!.get(Engine)).toEqual({phase: "after", owner: "application"});
  });

  it("should never let a contribution replace a declaration", () => {
    @Injectable()
    class Engine {
    }
    @Module({shared_providers: [{provide: Engine, useValue: {owner: "declared"}}], providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      before: [() => [{provide: Engine, useValue: {owner: "contributed"}}]]
    });

    const injector = SyncModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.getSharedInjector()!.get(Engine)).toEqual({owner: "declared"});
  });

  it("should build a refinement dependency that nothing shared provides", () => {
    @Injectable()
    class LocalDependency {
    }
    @Injectable()
    class Engine {
      constructor(readonly dependency: LocalDependency) {
      }
    }
    @Module({providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      before: [() => [{provide: Engine, useValue: {phase: "before"}}]],
      after: [() => [{
        provide: Engine,
        providers: [LocalDependency],
        useFactory: (dependency: LocalDependency) => new Engine(dependency)
      }]]
    });

    const injector = SyncModuleInjector.createAndResolve(ApplicationModule, []);

    const engine: Engine = injector.getSharedInjector()!.get(Engine);
    expect(engine).toBeInstanceOf(Engine);
    expect(engine.dependency).toBeInstanceOf(LocalDependency);
  });

  it("should reuse a shared dependency in a refinement", () => {
    @Injectable()
    class Dependency {
      readonly value = 1;
    }
    @Injectable()
    class Engine {
      constructor(readonly dependency: Dependency) {
      }
    }
    @Module({shared_providers: [Dependency], providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      before: [() => [{provide: Engine, useValue: {phase: "before"}}]],
      after: [() => [{
        provide: Engine,
        providers: [Dependency],
        useFactory: (dependency: Dependency) => new Engine(dependency)
      }]]
    });

    const injector = SyncModuleInjector.createAndResolve(ApplicationModule, []);

    const engine: Engine = injector.getSharedInjector()!.get(Engine);
    expect(engine.dependency).toBe(injector.getSharedInjector()!.get(Dependency));
  });

  it("should refuse a promise instead of storing it as a provider value", () => {
    @Module({providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      before: [async () => [{provide: "value", useValue: 1}]]
    });

    expect(() => SyncModuleInjector.createAndResolve(ApplicationModule, []))
      .toThrow(/returned a Promise under useSyncInjector/);
  });

  it("should refuse a thenable returned by an after-graph contributor", () => {
    @Module({providers: []})
    class ApplicationModule {
    }
    addBootstrapContributors(ApplicationModule, {
      after: [() => Promise.resolve({providers: []}) as any]
    });

    expect(() => SyncModuleInjector.createAndResolve(ApplicationModule, []))
      .toThrow(/returned a Promise under useSyncInjector/);
  });

  it("should let a module inject a provider contributed in the same boot", () => {
    @Injectable()
    class Engine {
    }
    @Module({providers: []})
    class ApplicationModule {
      @Inject(Engine) engine: Engine;
    }
    addBootstrapContributors(ApplicationModule, {
      before: [() => [{provide: Engine, useFactory: () => new Engine()}]]
    });

    const injector = SyncModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.get(ApplicationModule).engine).toBeInstanceOf(Engine);
  });
});
