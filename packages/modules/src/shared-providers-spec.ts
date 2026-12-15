import {Inject, Injectable} from "@typeix/di";
import {Module} from "./module";
import {ModuleInjector} from "./injector";
import {SyncModuleInjector} from "./sync-injector";
import {collectSharedProviders} from "./shared-providers";

/**
 * `shared_providers`: declared by any module, built once on the shared injector, visible everywhere.
 *
 * The distinction the cases keep returning to: a **declaration** owns its token in every phase and
 * beats both an explicit shared list and a bootstrap contribution; a module's own `providers` entry
 * still wins **inside that module**, because `get()` is local first.
 */

describe("shared provider resolution", () => {

  it("should resolve a declaration from a module that never imports it", async () => {
    @Injectable()
    class Config {
    }
    @Module({shared_providers: [Config], providers: []})
    class ConfigModule {
    }
    @Module({providers: []})
    class UnrelatedModule {
    }
    @Module({imports: [ConfigModule, UnrelatedModule], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.getInjector(UnrelatedModule)!.get(Config)).toBeInstanceOf(Config);
    expect(injector.getInjector(UnrelatedModule)!.get(Config)).toBe(injector.getSharedInjector()!.get(Config));
  });

  it("should resolve a declaration from the module that declares it", async () => {
    @Injectable()
    class Config {
    }
    @Module({shared_providers: [Config], providers: []})
    class ConfigModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ConfigModule, []);

    expect(injector.getInjector(ConfigModule)!.get(Config)).toBe(injector.getSharedInjector()!.get(Config));
  });

  it("should declare a shared provider on the root module", async () => {
    @Injectable()
    class Config {
    }
    @Module({shared_providers: [Config], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(collectSharedProviders(ApplicationModule).map(item => item.provide)).toEqual([Config]);
    expect(injector.get(ApplicationModule)).toBeInstanceOf(ApplicationModule);
  });

  it("should build a shared provider once for the whole application", async () => {
    let created = 0;
    @Injectable()
    class Clock {
      constructor() {
        created++;
      }
    }
    @Module({shared_providers: [Clock], providers: []})
    class ClockModule {
    }
    @Module({imports: [ClockModule], providers: []})
    class FirstModule {
    }
    @Module({imports: [ClockModule], providers: []})
    class SecondModule {
    }
    @Module({imports: [FirstModule, SecondModule], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(created).toBe(1);
    expect(injector.getInjector(FirstModule)!.get(Clock)).toBe(injector.getInjector(SecondModule)!.get(Clock));
  });

  it("should resolve a shared provider that injects another shared provider", async () => {
    @Injectable()
    class Clock {
      readonly now = 42;
    }
    @Injectable()
    class Scheduler {
      constructor(readonly clock: Clock) {
      }
    }
    @Module({shared_providers: [Clock], providers: []})
    class ClockModule {
    }
    /** the declaration order of the graph is what puts `Clock` on the injector first */
    @Module({imports: [ClockModule], shared_providers: [Scheduler], providers: []})
    class SchedulerModule {
    }
    @Module({imports: [SchedulerModule], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    const scheduler: Scheduler = injector.getSharedInjector()!.get(Scheduler);
    expect(scheduler).toBeInstanceOf(Scheduler);
    expect(scheduler.clock).toBe(injector.getSharedInjector()!.get(Clock));
    expect(scheduler.clock.now).toBe(42);
  });

  it("should let a module keep a local provider for a shared token", async () => {
    @Injectable()
    class Token {
    }
    @Module({shared_providers: [{provide: Token, useValue: {origin: "shared"}}], providers: []})
    class SharedModule {
    }
    @Module({providers: [{provide: Token, useValue: {origin: "local"}}]})
    class LocalModule {
      @Inject(Token) token: any;
    }
    @Module({imports: [SharedModule, LocalModule], providers: []})
    class ApplicationModule {
      @Inject(Token) token: any;
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    /** local wins inside the module that declares the provider, the shared one everywhere else */
    expect(injector.get(LocalModule).token.origin).toBe("local");
    expect(injector.get(ApplicationModule).token.origin).toBe("shared");
    expect(injector.getInjector(SharedModule)!.get(Token).origin).toBe("shared");
  });

  it("should hand the same shared instance to every module class that injects it", async () => {
    @Injectable()
    class Config {
    }
    @Module({shared_providers: [Config], providers: []})
    class ConfigModule {
    }
    @Module({providers: []})
    class FirstModule {
      @Inject(Config) config: Config;
    }
    @Module({providers: []})
    class SecondModule {
      @Inject(Config) config: Config;
    }
    @Module({imports: [ConfigModule, FirstModule, SecondModule], providers: []})
    class ApplicationModule {
      @Inject(Config) config: Config;
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.get(FirstModule).config).toBe(injector.get(SecondModule).config);
    expect(injector.get(FirstModule).config).toBe(injector.get(ApplicationModule).config);
  });

  it("should resolve the declaration on the sync injector", () => {
    @Injectable()
    class Config {
    }
    @Module({shared_providers: [Config], providers: []})
    class ConfigModule {
    }
    @Module({providers: []})
    class UnrelatedModule {
      @Inject(Config) config: Config;
    }
    @Module({imports: [ConfigModule, UnrelatedModule], providers: []})
    class ApplicationModule {
    }

    const injector = SyncModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.get(UnrelatedModule).config).toBeInstanceOf(Config);
    expect(injector.get(UnrelatedModule).config).toBe(injector.getSharedInjector()!.get(Config));
  });
});

describe("shared provider declarations", () => {

  it("should dedupe the same declaration reached through a diamond", () => {
    @Injectable()
    class Clock {
    }
    @Module({shared_providers: [Clock], providers: []})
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

    expect(collectSharedProviders(ApplicationModule).length).toBe(1);
  });

  it("should fail when two modules declare the same token differently", () => {
    @Injectable()
    class Store {
    }
    @Injectable()
    class OtherStore {
    }
    @Module({shared_providers: [{provide: Store, useClass: OtherStore}], providers: []})
    class LeftModule {
    }
    @Module({shared_providers: [Store], providers: []})
    class RightModule {
    }
    @Module({imports: [LeftModule, RightModule], providers: []})
    class ApplicationModule {
    }

    expect(() => collectSharedProviders(ApplicationModule))
      .toThrow(/Shared provider Store is declared in both LeftModule and RightModule/);
  });

  it("should fail the boot on the sync injector for a conflicting declaration", () => {
    @Injectable()
    class Store {
    }
    @Injectable()
    class OtherStore {
    }
    @Module({shared_providers: [{provide: Store, useClass: OtherStore}], providers: []})
    class LeftModule {
    }
    @Module({shared_providers: [Store], providers: []})
    class RightModule {
    }
    @Module({imports: [LeftModule, RightModule], providers: []})
    class ApplicationModule {
    }

    expect(() => SyncModuleInjector.createAndResolve(ApplicationModule, []))
      .toThrow(/Shared provider Store is declared in both LeftModule and RightModule/);
  });

  it("should allow the same token declared identically in two modules", async () => {
    @Injectable()
    class Clock {
    }
    @Module({shared_providers: [Clock], providers: []})
    class LeftModule {
    }
    @Module({shared_providers: [Clock], providers: []})
    class RightModule {
    }
    @Module({imports: [LeftModule, RightModule], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.getSharedInjector()!.get(Clock)).toBeInstanceOf(Clock);
  });

  it("should keep a declaration over an explicit shared list", async () => {
    @Injectable()
    class Clock {
    }
    @Module({shared_providers: [Clock], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, [{
      provide: Clock,
      useValue: {origin: "explicit"}
    }]);

    expect(injector.getSharedInjector()!.get(Clock)).toBeInstanceOf(Clock);
  });

  it("should keep a declaration over an explicit shared list on the sync injector", () => {
    @Injectable()
    class Clock {
    }
    @Module({shared_providers: [Clock], providers: []})
    class ApplicationModule {
    }

    const injector = SyncModuleInjector.createAndResolve(ApplicationModule, [{
      provide: Clock,
      useValue: {origin: "explicit"}
    }]);

    expect(injector.getSharedInjector()!.get(Clock)).toBeInstanceOf(Clock);
  });

  it("should accept an explicit shared provider that nothing declares", async () => {
    @Injectable()
    class Clock {
    }
    @Module({providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, [Clock]);

    expect(injector.getSharedInjector()!.get(Clock)).toBeInstanceOf(Clock);
  });

  it("should build an explicit shared list without a module class on the sync injector", () => {
    @Injectable()
    class Clock {
    }
    const injector = new SyncModuleInjector();
    expect(injector.getSharedInjector()).toBeUndefined();

    injector.createAndResolveSharedProviders([Clock]);

    expect(injector.getSharedInjector()!.get(Clock)).toBeInstanceOf(Clock);
  });

  it("should declare a provider object with its own dependencies", async () => {
    @Injectable()
    class Clock {
    }
    @Module({
      shared_providers: [Clock, {
        provide: "scheduler",
        providers: [Clock],
        useFactory: (clock: Clock) => ({clock})
      }],
      providers: []
    })
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.getSharedInjector()!.get("scheduler").clock).toBe(injector.getSharedInjector()!.get(Clock));
  });

  it("should expose the shared injector only after it is built", async () => {
    @Injectable()
    class Clock {
    }
    @Module({shared_providers: [Clock], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = new ModuleInjector();
    expect(injector.getSharedInjector()).toBeUndefined();

    await injector.createAndResolveSharedProviders([], ApplicationModule);

    expect(injector.getSharedInjector()).toBeDefined();
    expect(injector.getSharedInjector()!.get(Clock)).toBeInstanceOf(Clock);
  });

  it("should not leak a shared declaration into a sibling as a module instance", async () => {
    @Injectable()
    class Clock {
    }
    @Module({shared_providers: [Clock], providers: []})
    class ClockModule {
    }
    @Module({imports: [ClockModule], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    /** the token is a provider, not a module - `get` looks up modules and must not answer it */
    expect(injector.has(Clock)).toBe(false);
    expect(() => injector.get(Clock)).toThrow(/Module Clock is not initialized/);
  });
});
