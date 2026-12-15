import {Inject, Injectable} from "@typeix/di";
import {Module, ModuleInjector, runAsyncScope} from "@typeix/modules";

describe("module system", () => {

  it("should resolve an imported exported provider from the importing module", async () => {
    @Injectable()
    class ExportedService {
      readonly source = "imported";
    }

    @Module({providers: [ExportedService], exports: [ExportedService]})
    class ExportedModule {
    }

    @Module({imports: [ExportedModule], providers: []})
    class ConsumerModule {
      @Inject() exported: ExportedService;
    }

    const injector = await ModuleInjector.createAndResolve(ConsumerModule, []);
    const consumer = injector.getInjector(ConsumerModule);
    expect(consumer.get(ExportedService)).toBeInstanceOf(ExportedService);
    expect(consumer.get(ConsumerModule).exported).toBe(injector.getInjector(ExportedModule).get(ExportedService));
  });

  it("should document that a module provider injecting an imported exported provider fails at boot", async () => {
    @Injectable()
    class ExportedService {
    }

    @Module({providers: [ExportedService], exports: [ExportedService]})
    class ExportedModule {
    }

    @Injectable()
    class ConsumerService {
      @Inject() exported: ExportedService;
    }

    @Module({imports: [ExportedModule], providers: [ConsumerService]})
    class ConsumerModule {
    }

    /**
     * Finding M-1: exported providers are appended after the importing module's own providers, and
     * providers are constructed in list order, so `ConsumerService` is built before the export is
     * bound and fails with a misleading missing-provider error.
     */
    await expect(ModuleInjector.createAndResolve(ConsumerModule, [])).rejects.toThrow(
      /No provider ExportedService on class ConsumerService/
    );
  });

  it("should keep a non-exported imported provider out of the importing module", async () => {
    @Injectable()
    class PrivateService {
      readonly hidden = true;
    }

    @Module({providers: [PrivateService]})
    class PrivateModule {
    }

    @Module({imports: [PrivateModule], providers: []})
    class ImporterModule {
    }

    const injector = await ModuleInjector.createAndResolve(ImporterModule, []);
    expect(injector.getInjector(PrivateModule).get(PrivateService)).toBeInstanceOf(PrivateService);
    expect(injector.getInjector(ImporterModule).has(PrivateService)).toBe(false);
    expect(() => injector.getInjector(ImporterModule).get(PrivateService)).toThrow(/No provider PrivateService/);
  });

  it("should publish shared providers to every module injector", async () => {
    @Injectable()
    class SharedConfig {
      readonly value = "shared";
    }

    @Module({shared_providers: [SharedConfig], providers: []})
    class SharedModule {
    }

    @Injectable()
    class ServiceA {
      @Inject() config: SharedConfig;
    }

    @Module({providers: [ServiceA]})
    class ModuleA {
    }

    @Module({providers: []})
    class ModuleB {
    }

    @Module({imports: [SharedModule, ModuleA, ModuleB], providers: []})
    class Root {
    }

    const injector = await ModuleInjector.createAndResolve(Root, []);
    const shared = injector.getSharedInjector()!;
    expect(shared.get(SharedConfig)).toBeInstanceOf(SharedConfig);
    expect(injector.getInjector(ModuleA).get(SharedConfig)).toBe(shared.get(SharedConfig));
    expect(injector.getInjector(ModuleB).get(SharedConfig)).toBe(shared.get(SharedConfig));
    expect(injector.getInjector(ModuleA).get(ServiceA).config).toBe(shared.get(SharedConfig));
  });

  it("should fail the boot when two modules declare different shared providers for one token", async () => {
    @Module({shared_providers: [{provide: "config", useValue: {a: 1}}], providers: []})
    class FirstModule {
    }

    @Module({shared_providers: [{provide: "config", useValue: {a: 2}}], providers: []})
    class SecondModule {
    }

    @Module({imports: [FirstModule, SecondModule], providers: []})
    class Root {
    }

    await expect(ModuleInjector.createAndResolve(Root, [])).rejects.toThrow(
      "Shared provider config is declared in both FirstModule and SecondModule, remove one of them"
    );
  });

  it("should process a diamond import graph once", async () => {
    let constructed = 0;

    @Injectable()
    class DiamondService {
      constructor() {
        constructed += 1;
      }
    }

    @Module({providers: [DiamondService], exports: [DiamondService]})
    class LeafModule {
    }

    @Module({imports: [LeafModule], providers: []})
    class LeftModule {
    }

    @Module({imports: [LeafModule], providers: []})
    class RightModule {
    }

    @Module({imports: [LeftModule, RightModule], providers: []})
    class Root {
    }

    const injector = await ModuleInjector.createAndResolve(Root, []);
    expect(injector.getInjector(LeafModule).get(DiamondService)).toBeInstanceOf(DiamondService);
    expect(injector.getInjector(LeftModule).get(DiamondService)).toBe(injector.getInjector(LeafModule).get(DiamondService));
    expect(injector.getInjector(RightModule).get(DiamondService)).toBe(injector.getInjector(LeafModule).get(DiamondService));
    expect(constructed).toBe(1);
  });

  it("should report a circular module import with the cycle path", async () => {
    /** both classes must exist before their import lists can reference each other */
    class LoopA {
    }
    class LoopB {
    }
    Module({imports: [LoopB], providers: []})(LoopA);
    Module({imports: [LoopA], providers: []})(LoopB);

    await expect(ModuleInjector.createAndResolve(LoopA, [])).rejects.toThrow(
      /Circular module import: .*Loop[AB].*Loop[AB]/
    );
  });

  it("should refuse a module that was already initialised on the same injector", async () => {
    @Module({providers: []})
    class Single {
    }

    const injector = new ModuleInjector();
    const shared = await injector.createAndResolveSharedProviders([], Single);
    await injector.createAndResolve(Single, shared);
    await expect(injector.createAndResolve(Single, shared)).rejects.toThrow("Module Single is already initialized");
  });

  it("should refuse importing an undecorated class", async () => {
    class Plain {
    }

    @Module({imports: [Plain], providers: []})
    class Root {
    }

    await expect(ModuleInjector.createAndResolve(Root, [])).rejects.toThrow(
      "Module Plain is not decorated with @Module, only a class decorated with @Module can be initialized or imported"
    );
  });

  it("should dispose scoped child injectors and reject use after dispose", async () => {
    @Injectable()
    class ScopedService {
      @Inject("tenant") tenant: string;
    }

    @Module({providers: []})
    class ScopedModule {
    }

    const injector = await ModuleInjector.createAndResolve(ScopedModule, []);
    const scope = injector.createScope([{provide: "tenant", useValue: "acme"}]);
    const resolved = await scope.resolve(ScopedService, ScopedModule);
    expect(resolved.tenant).toBe("acme");
    expect(scope.get("tenant")).toBe("acme");

    const childCount = injector.getInjector(ScopedModule).getChildren().length;
    expect(childCount).toBe(1);
    scope.dispose();
    expect(injector.getInjector(ScopedModule).getChildren().length).toBe(0);
    await expect(scope.resolve(ScopedService, ScopedModule)).rejects.toThrow(
      "@typeix/modules: the scope was already disposed"
    );
  });

  it("should run work in a scope and always dispose it, even when the work fails", async () => {
    @Injectable()
    class Work {
      @Inject("context") context: string;
    }

    @Module({providers: []})
    class WorkModule {
    }

    const injector = await ModuleInjector.createAndResolve(WorkModule, []);
    const result = await runAsyncScope(injector, [{provide: "context", useValue: "ok"}], async scope => {
      return (await scope.resolve(Work, WorkModule)).context;
    });
    expect(result).toBe("ok");
    expect(injector.getInjector(WorkModule).getChildren().length).toBe(0);

    await expect(runAsyncScope(injector, [{provide: "context", useValue: "fail"}], async () => {
      throw new Error("work failed");
    })).rejects.toThrow("work failed");
    expect(injector.getInjector(WorkModule).getChildren().length).toBe(0);
  });

  it("should remove an initialised module and destroy its injector", async () => {
    @Injectable()
    class Removable {
    }

    @Module({providers: [Removable]})
    class RemovableModule {
    }

    const injector = await ModuleInjector.createAndResolve(RemovableModule, []);
    const moduleInjector = injector.getInjector(RemovableModule);
    const service = moduleInjector.get(Removable);
    expect(service).toBeInstanceOf(Removable);
    expect(injector.remove(RemovableModule)).toBe(true);
    expect(injector.remove(RemovableModule)).toBe(false);
    expect(() => moduleInjector.get(Removable)).toThrow(/No provider Removable/);
    expect(injector.has(RemovableModule)).toBe(false);
  });

  it("should keep module provider instances isolated from Mutating the module instance", async () => {
    @Injectable()
    class Stateful {
      count = 0;
    }

    @Module({providers: [Stateful]})
    class StatefulModule {
      @Inject(Stateful) state: Stateful;
    }

    const injector = await ModuleInjector.createAndResolve(StatefulModule, []);
    const a = injector.getInjector(StatefulModule).get(Stateful);
    a.count += 1;
    const b = injector.getInjector(StatefulModule).get(Stateful);
    expect(b.count).toBe(1);
    const rootModule = injector.get(StatefulModule);
    expect(rootModule.state).toBe(a);
  });
});
