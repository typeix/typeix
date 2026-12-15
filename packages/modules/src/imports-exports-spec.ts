import {Inject, Injectable, verifyProvider} from "@typeix/di";
import {Module} from "./module";
import {ModuleInjector} from "./injector";
import {SyncModuleInjector} from "./sync-injector";

/**
 * How `imports` and `exports` bind tokens.
 *
 * The rule the whole graph rests on: an `export` binds the token to the **resolved instance** of the
 * exporting module, a local `providers` entry always wins over an exported one, and a token that is
 * neither is not visible to the importer. These cases pin that, including the failures.
 */

describe("exports", () => {

  it("should hand the exported instance to the importing module", async () => {
    let created = 0;
    @Injectable()
    class Service {
      constructor() {
        created++;
      }
    }
    @Module({providers: [Service], exports: [Service]})
    class ProviderModule {
    }
    @Module({imports: [ProviderModule], providers: []})
    class ConsumerModule {
      @Inject(Service) service: Service;
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ConsumerModule, []);

    expect(created).toBe(1);
    expect(injector.get(ConsumerModule).service).toBe(injector.getInjector(ProviderModule)!.get(Service));
  });

  it("should re-export through a chain unchanged", async () => {
    let created = 0;
    @Injectable()
    class Service {
      constructor() {
        created++;
      }
    }
    @Module({providers: [Service], exports: [Service]})
    class BaseModule {
    }
    @Module({imports: [BaseModule], exports: [Service], providers: []})
    class MiddleModule {
    }
    @Module({imports: [MiddleModule], providers: []})
    class TopModule {
      @Inject(Service) service: Service;
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(TopModule, []);

    expect(created).toBe(1);
    expect(injector.get(TopModule).service).toBe(injector.getInjector(BaseModule)!.get(Service));
  });

  it("should prefer a local provider over an exported one with the same token", async () => {
    @Injectable()
    class Service {
    }
    @Module({providers: [{provide: Service, useValue: {origin: "exported"}}], exports: [Service]})
    class ProviderModule {
    }
    @Module({
      imports: [ProviderModule],
      providers: [{provide: Service, useValue: {origin: "local"}}]
    })
    class ConsumerModule {
      @Inject(Service) service: any;
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ConsumerModule, []);

    expect(injector.get(ConsumerModule).service.origin).toBe("local");
    expect(injector.getInjector(ProviderModule)!.get(Service).origin).toBe("exported");
  });

  it("should accept a provider object in the export list", async () => {
    @Injectable()
    class Service {
    }
    @Module({providers: [{provide: Service, useClass: Service}], exports: [{provide: Service, useClass: Service}]})
    class ProviderModule {
    }
    @Module({imports: [ProviderModule], providers: []})
    class ConsumerModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ConsumerModule, []);

    expect(injector.getInjector(ConsumerModule)!.get(Service)).toBeInstanceOf(Service);
    expect(injector.getInjector(ConsumerModule)!.get(Service)).toBe(injector.getInjector(ProviderModule)!.get(Service));
  });

  it("should export an instance that is also a shared provider", async () => {
    @Injectable()
    class Service {
    }
    @Module({shared_providers: [Service], providers: [Service], exports: [Service]})
    class ProviderModule {
    }
    @Module({imports: [ProviderModule], providers: []})
    class ConsumerModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ConsumerModule, []);

    /** the local provider of the exporting module wins over the shared one, and both sides agree */
    const local = injector.getInjector(ProviderModule)!.get(Service);
    expect(local).toBe(injector.getInjector(ConsumerModule)!.get(Service));
    expect(local).not.toBe(injector.getSharedInjector()!.get(Service));
  });

  it("should not make a provider visible without an export", async () => {
    @Injectable()
    class Service {
    }
    @Module({providers: [Service]})
    class ProviderModule {
    }
    @Module({imports: [ProviderModule], providers: []})
    class ConsumerModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ConsumerModule, []);

    expect(() => injector.getInjector(ConsumerModule)!.get(Service)).toThrow(/No provider Service/);
    expect(injector.getInjector(ProviderModule)!.get(Service)).toBeInstanceOf(Service);
  });

  it("should not re-export an import unless it is listed in exports", async () => {
    @Injectable()
    class Service {
    }
    @Module({providers: [Service], exports: [Service]})
    class BaseModule {
    }
    /** imports the base module but re-exports nothing */
    @Module({imports: [BaseModule], providers: []})
    class MiddleModule {
    }
    @Module({imports: [MiddleModule], providers: []})
    class TopModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(TopModule, []);

    expect(() => injector.getInjector(TopModule)!.get(Service)).toThrow(/No provider Service/);
  });

  it("should fail the boot when a module exports a token it does not provide", async () => {
    @Injectable()
    class Missing {
    }
    @Module({providers: [], exports: [Missing]})
    class BrokenModule {
    }
    @Module({imports: [BrokenModule], providers: []})
    class ConsumerModule {
    }

    await expect(ModuleInjector.createAndResolve(ConsumerModule, []))
      .rejects.toThrow(/No provider Missing/);
  });

  it("should keep every diamond importer on one exported instance", async () => {
    @Injectable()
    class Service {
    }
    @Module({providers: [Service], exports: [Service]})
    class BaseModule {
    }
    @Module({imports: [BaseModule], providers: []})
    class LeftModule {
      @Inject(Service) service: Service;
    }
    @Module({imports: [BaseModule], providers: []})
    class RightModule {
      @Inject(Service) service: Service;
    }
    @Module({imports: [LeftModule, RightModule], providers: []})
    class TopModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(TopModule, []);

    expect(injector.get(LeftModule).service).toBe(injector.get(RightModule).service);
    expect(injector.get(LeftModule).service).toBe(injector.getInjector(BaseModule)!.get(Service));
    /** `TopModule` does not import the base module itself and does not re-export through the middle */
    expect(() => injector.getInjector(TopModule)!.get(Service)).toThrow(/No provider Service/);
  });

  it("should resolve exports on the sync injector", () => {
    @Injectable()
    class Service {
    }
    @Module({providers: [Service], exports: [Service]})
    class BaseModule {
    }
    @Module({imports: [BaseModule], exports: [Service], providers: []})
    class MiddleModule {
    }
    @Module({imports: [MiddleModule], providers: []})
    class TopModule {
      @Inject(Service) service: Service;
    }

    const injector = SyncModuleInjector.createAndResolve(TopModule, []);

    expect(injector.get(TopModule).service).toBe(injector.getInjector(BaseModule)!.get(Service));
  });

  it("should keep local precedence on the sync injector", () => {
    @Injectable()
    class Service {
    }
    @Module({providers: [{provide: Service, useValue: {origin: "exported"}}], exports: [Service]})
    class ProviderModule {
    }
    @Module({
      imports: [ProviderModule],
      providers: [{provide: Service, useValue: {origin: "local"}}]
    })
    class ConsumerModule {
    }

    const injector = SyncModuleInjector.createAndResolve(ConsumerModule, []);

    expect(injector.getInjector(ConsumerModule)!.get(Service).origin).toBe("local");
  });
});

describe("imports", () => {

  it("should initialize every import exactly once across a deep chain", async () => {
    const created: Array<string> = [];
    @Injectable()
    class Leaf {
    }
    @Module({providers: [Leaf]})
    class A {
      constructor() {
        created.push("A");
      }
    }
    @Module({imports: [A], providers: []})
    class B {
      constructor() {
        created.push("B");
      }
    }
    @Module({imports: [B], providers: []})
    class C {
      constructor() {
        created.push("C");
      }
    }
    @Module({imports: [C, A], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(created).toEqual(["A", "B", "C"]);
    expect(injector.getAllMetadata().size).toBe(4);
  });

  it("should keep sibling injectors isolated", async () => {
    @Injectable()
    class LeftService {
    }
    @Injectable()
    class RightService {
    }
    @Module({providers: [LeftService]})
    class LeftModule {
    }
    @Module({providers: [RightService]})
    class RightModule {
    }
    @Module({imports: [LeftModule, RightModule], providers: []})
    class ApplicationModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(() => injector.getInjector(LeftModule)!.get(RightService)).toThrow(/No provider RightService/);
    expect(() => injector.getInjector(RightModule)!.get(LeftService)).toThrow(/No provider LeftService/);
  });

  it("should resolve a provider of the root module from the root module class", async () => {
    @Injectable()
    class RootService {
    }
    @Module({providers: [RootService]})
    class ApplicationModule {
      @Inject(RootService) service: RootService;
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ApplicationModule, []);

    expect(injector.get(ApplicationModule).service).toBeInstanceOf(RootService);
  });

  it("should accept an import declared as a provider object", async () => {
    @Injectable()
    class Service {
    }
    @Module({providers: [Service], exports: [Service]})
    class ProviderModule {
    }
    @Module({imports: [verifyProvider(ProviderModule)], providers: []})
    class ConsumerModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ConsumerModule, []);

    expect(injector.getInjector(ConsumerModule)!.get(Service)).toBeInstanceOf(Service);
  });

  it("should treat an empty import list and an absent one the same", async () => {
    @Module({providers: []})
    class WithoutImports {
    }
    @Module({imports: [], providers: []})
    class WithEmptyImports {
    }

    const first: ModuleInjector = await ModuleInjector.createAndResolve(WithoutImports, []);
    const second: ModuleInjector = await ModuleInjector.createAndResolve(WithEmptyImports, []);

    expect(first.getAllMetadata().size).toBe(1);
    expect(second.getAllMetadata().size).toBe(1);
  });

  it("should let a module import two modules exporting different tokens", async () => {
    @Injectable()
    class First {
    }
    @Injectable()
    class Second {
    }
    @Module({providers: [First], exports: [First]})
    class FirstModule {
    }
    @Module({providers: [Second], exports: [Second]})
    class SecondModule {
    }
    @Module({imports: [FirstModule, SecondModule], providers: []})
    class ConsumerModule {
      @Inject(First) first: First;
      @Inject(Second) second: Second;
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ConsumerModule, []);

    expect(injector.get(ConsumerModule).first).toBeInstanceOf(First);
    expect(injector.get(ConsumerModule).second).toBeInstanceOf(Second);
  });

  it("should let the importing module override one exported token and keep the other", async () => {
    @Injectable()
    class First {
    }
    @Injectable()
    class Second {
    }
    @Module({
      providers: [{provide: First, useValue: {origin: "exported"}}, {provide: Second, useValue: {origin: "exported"}}],
      exports: [First, Second]
    })
    class ProviderModule {
    }
    @Module({
      imports: [ProviderModule],
      providers: [{provide: First, useValue: {origin: "local"}}]
    })
    class ConsumerModule {
    }

    const injector: ModuleInjector = await ModuleInjector.createAndResolve(ConsumerModule, []);

    expect(injector.getInjector(ConsumerModule)!.get(First).origin).toBe("local");
    expect(injector.getInjector(ConsumerModule)!.get(Second).origin).toBe("exported");
  });
});
