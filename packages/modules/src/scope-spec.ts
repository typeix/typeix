import {Inject, Injectable} from "@typeix/di";
import {getClassMetadata} from "@typeix/metadata";
import {Module} from "./module";
import {ModuleInjector} from "./injector";
import {SyncModuleInjector} from "./sync-injector";

class TenantContext {
  id: string;
}

@Injectable()
class Job {
  @Inject(TenantContext) tenant: TenantContext;

  tenantId(): string {
    return this.tenant.id;
  }
}

@Injectable()
class SharedService {
  readonly token = {};
}

@Injectable()
class DeclaredService {
  readonly id = {};
}

@Injectable()
class ControllerService {
}

@Module({providers: [DeclaredService]})
class AppModule {
}

@Module({providers: []})
class ControllerModule {
}

@Module({imports: [ControllerModule], providers: [DeclaredService]})
class RootWithImports {
}

(ControllerModule as any);
const controllerConfig: any = getClassMetadata(Module, ControllerModule) as any;
controllerConfig.args.controllers = [ControllerService];

describe("ModuleScope", () => {

  it("should resolve a class with a context value inside runInScope and dispose afterwards", async () => {
    const injector = await ModuleInjector.createAndResolve(AppModule, []);
    const childrenBefore = (injector.getInjector(AppModule) as any).getChildren().length;
    let captured: any;
    const result = await injector.runInScope(
      [{provide: TenantContext, useValue: {id: "tenant-a"}}],
      async scope => {
        captured = scope;
        expect(scope.has(TenantContext)).toBe(true);
        expect(scope.get<TenantContext>(TenantContext).id).toBe("tenant-a");
        const job = await scope.resolve<Job>(Job, AppModule);
        expect(scope.get<TenantContext>(TenantContext).id).toBe("tenant-a");
        expect(scope.get<TenantContext>(TenantContext, AppModule).id).toBe("tenant-a");
        return job.tenantId();
      }
    );
    expect(result).toBe("tenant-a");
    expect(() => captured.get(TenantContext)).toThrow(/already disposed/);
    await expect(captured.resolve(Job, AppModule)).rejects.toThrow(/already disposed/);
    await expect(captured.injectorFor(AppModule)).rejects.toThrow(/already disposed/);
    expect((injector.getInjector(AppModule) as any).getChildren().length).toBe(childrenBefore);
  });

  it("should isolate concurrent scopes", async () => {
    const injector = await ModuleInjector.createAndResolve(AppModule, []);
    const results = await Promise.all(["a", "b", "c"].map(id =>
      injector.runInScope([{provide: TenantContext, useValue: {id}}], async scope => {
        const job = await scope.resolve<Job>(Job, AppModule);
        await new Promise(resolve => setTimeout(resolve, 5));
        return job.tenantId();
      })
    ));
    expect(results).toEqual(["a", "b", "c"]);
  });

  it("should return existing shared singletons without building a second instance", async () => {
    const injector = await ModuleInjector.createAndResolve(AppModule, [SharedService]);
    const shared = injector.getSharedInjector().get(SharedService);
    const resolved = await injector.runInScope([], async scope => scope.resolve<SharedService>(SharedService));
    expect(resolved).toBe(shared);
  });

  it("should resolve a declared provider without a module and reuse the child injector", async () => {
    const injector = await ModuleInjector.createAndResolve(AppModule, []);
    const parentInstance = injector.getInjector(AppModule).get(DeclaredService);
    const scope = injector.createScope([]);
    const first = await scope.resolve<DeclaredService>(DeclaredService);
    const second = await scope.resolve<DeclaredService>(DeclaredService);
    expect(first).not.toBe(parentInstance);
    expect(second).toBe(first);
    expect(scope.get<DeclaredService>(DeclaredService)).toBe(first);
    expect(scope.has(DeclaredService)).toBe(true);
    expect(await scope.injectorFor(AppModule)).toBe(await scope.injectorFor(AppModule));
    scope.dispose();
  });

  it("should fall back to the module injector for get and report controllers without an instance", async () => {
    const injector = await ModuleInjector.createAndResolve(RootWithImports, []);
    const scope = injector.createScope([]);
    expect(scope.has(DeclaredService)).toBe(true);
    expect(() => scope.get(ControllerService)).toThrow(/no provider for/);
    const controller = await scope.resolve<ControllerService>(ControllerService);
    expect(controller).toBeInstanceOf(ControllerService);
    const declared = await scope.resolve<DeclaredService>(DeclaredService);
    expect(declared).toBeInstanceOf(DeclaredService);
    expect(await scope.resolve<ControllerService>(ControllerService)).toBe(controller);
    expect(scope.get<DeclaredService>(DeclaredService)).toBe(declared);
    expect(scope.has(DeclaredService)).toBe(true);
    scope.dispose();
  });

  it("should report an unknown provider and an uninitialized module", async () => {
    const injector = await ModuleInjector.createAndResolve(AppModule, []);
    class Unknown {
    }
    await expect(injector.runInScope([], async scope => scope.resolve(Unknown)))
      .rejects.toThrow(/no module of this application declares/);
    const missingModule = getClassMetadata(Module, AppModule) as any;
    expect(missingModule).toBeDefined();
    await expect(injector.runInScope([], async scope => scope.resolve(Job, class Uninitialized {})))
      .rejects.toThrow(/is not initialized/);
  });

  it("should create a scope directly and report missing tokens", async () => {
    const injector = await ModuleInjector.createAndResolve(AppModule, []);
    const scope = injector.createScope([]);
    expect(scope.has(TenantContext)).toBe(false);
    expect(() => scope.get(TenantContext)).toThrow(/no provider for/);
    const returned = await scope.resolve(Job, AppModule).then(() => "resolved").catch(error => error.message);
    expect(returned).toContain("No provider");
    scope.dispose();
    scope.dispose();
    expect(() => scope.get(TenantContext)).toThrow(/already disposed/);
  });
});

describe("SyncModuleScope", () => {

  it("should resolve synchronously and dispose", () => {
    const injector = SyncModuleInjector.createAndResolve(AppModule, []);
    let captured: any;
    const value = injector.runInScope(
      [{provide: TenantContext, useValue: {id: "sync-tenant"}}],
      scope => {
        captured = scope;
        expect(scope.has(TenantContext)).toBe(true);
        expect(scope.get<TenantContext>(TenantContext).id).toBe("sync-tenant");
        expect(scope.get<TenantContext>(TenantContext, AppModule).id).toBe("sync-tenant");
        return scope.resolve<Job>(Job, AppModule).tenantId();
      }
    );
    expect(value).toBe("sync-tenant");
    expect(() => captured.get(TenantContext)).toThrow(/already disposed/);
    expect(() => captured.resolve(Job, AppModule)).toThrow(/already disposed/);
    expect(() => captured.injectorFor(AppModule)).toThrow(/already disposed/);
  });

  it("should resolve declared, controller and shared providers", () => {
    const injector = SyncModuleInjector.createAndResolve(RootWithImports, [SharedService]);
    const scope = injector.createScope([]);
    expect(() => scope.get(ControllerService)).toThrow(/no provider for/);
    const controller = scope.resolve<ControllerService>(ControllerService);
    expect(controller).toBeInstanceOf(ControllerService);
    const declared = scope.resolve<DeclaredService>(DeclaredService);
    expect(declared).toBeInstanceOf(DeclaredService);
    expect(scope.resolve<DeclaredService>(DeclaredService)).toBe(declared);
    expect(scope.get<DeclaredService>(DeclaredService)).toBe(declared);
    expect(scope.get<SharedService>(SharedService)).toBe(injector.getSharedInjector().get(SharedService));
    expect(scope.has(DeclaredService)).toBe(true);
    expect(scope.has(ControllerService)).toBe(true);
    expect(scope.injectorFor(RootWithImports)).toBe(scope.injectorFor(RootWithImports));
    class Unknown {
    }
    expect(() => scope.resolve(Unknown)).toThrow(/no module of this application declares/);
    expect(() => scope.resolve(Job, class Uninitialized {})).toThrow(/is not initialized/);
    scope.dispose();
    scope.dispose();
  });

  it("should check module providers before a child exists and share singletons", () => {
    const injector = SyncModuleInjector.createAndResolve(AppModule, [SharedService]);
    const shared = injector.getSharedInjector().get(SharedService);
    expect(injector.runInScope([], scope => scope.resolve(SharedService))).toBe(shared);
    const scope = injector.createScope([]);
    expect(scope.has(DeclaredService)).toBe(true);
    expect(scope.get(DeclaredService)).toBe(injector.getInjector(AppModule).get(DeclaredService));
    expect(scope.has(TenantContext)).toBe(false);
    expect(() => scope.get(TenantContext)).toThrow(/no provider for/);
    scope.dispose();

    const withContext = injector.createScope([{provide: TenantContext, useValue: {id: "ctx"}}]);
    expect(withContext.has(TenantContext)).toBe(true);
    expect(withContext.get<TenantContext>(TenantContext).id).toBe("ctx");
    const job = withContext.resolve<Job>(Job, AppModule);
    expect(job.tenantId()).toBe("ctx");
    expect(withContext.get<TenantContext>(TenantContext, AppModule).id).toBe("ctx");
    withContext.dispose();
  });

  it("should dispose a scope when the callback throws or returns a Promise", async () => {
    const injector = SyncModuleInjector.createAndResolve(AppModule, []);
    expect(() => injector.runInScope([], () => {
      throw new Error("sync failure");
    })).toThrow(/sync failure/);
    const pending = injector.runInScope([{provide: TenantContext, useValue: {id: "t"}}], scope => {
      expect(scope.has(TenantContext)).toBe(true);
      return Promise.resolve(scope.get<TenantContext>(TenantContext).id);
    });
    expect(await pending).toBe("t");
  });
});
