import {Controller, GET, Module, RootModule} from "../decorators";
import {Injectable} from "@typeix/di";
import {addBootstrapContributors} from "@typeix/modules";
import {Logger} from "@typeix/logger";
import {Router} from "@typeix/router";
import {createModuleInjector, pipeServer, SERVER_CONFIG} from "./server";
import {createServer} from "http";
import {AddressInfo} from "net";

@Controller({path: "/articles"})
class ArticlesController {
  @GET()
  list(): object {
    return {articles: []};
  }
}

@RootModule({shared_providers: [], controllers: [ArticlesController]})
class Application {
}

@Module({providers: [], controllers: []})
class NotARootModule {
}

describe("createModuleInjector", () => {

  it("should build the application graph without an http server", async () => {
    /**
     * The reason this function exists: a transport that owns its own listener - gRPC, for example -
     * must not have to stand up a dummy http server just to obtain an injector.
     */
    @RootModule({shared_providers: [], controllers: [ArticlesController]})
    class GrpcOnly {
    }
    const {moduleInjector, config} = await createModuleInjector(GrpcOnly);
    expect(moduleInjector).toBeTruthy();
    expect(config).toEqual({interceptors: []});
    await expect(moduleInjector).toBeTruthy();
  });

  it("should publish Router and Logger in shared_providers", async () => {
    @RootModule({shared_providers: [], controllers: []})
    class Bare {
    }
    const {moduleInjector} = await createModuleInjector(Bare);
    const injector: any = moduleInjector.getInjector(Bare);
    expect(injector.get(Router)).toBeInstanceOf(Router);
    expect(injector.get(Logger)).toBeInstanceOf(Logger);
  });

  it("should publish the effective configuration under SERVER_CONFIG", async () => {
    @RootModule({shared_providers: [], controllers: []})
    class Bare {
    }
    const {moduleInjector, config} = await createModuleInjector(Bare, {isMockServer: true});
    const injector: any = moduleInjector.getInjector(Bare);
    expect(config.isMockServer).toBe(true);
    expect(injector.get(SERVER_CONFIG)).toEqual(config);
  });

  it("should resolve a shared provider declared by an imported module", async () => {
    @Injectable()
    class Config {
      readonly value = "shared";
    }

    @Module({shared_providers: [Config], providers: []})
    class ConfigModule {
    }

    @Module({providers: []})
    class FeatureModule {
    }

    @RootModule({shared_providers: [], controllers: [], imports: [ConfigModule, FeatureModule]})
    class Application {
    }

    const {moduleInjector} = await createModuleInjector(Application);
    expect(moduleInjector.getSharedInjector()!.get(Config)).toBeInstanceOf(Config);
    expect(moduleInjector.getInjector(FeatureModule).get(Config)).toBeInstanceOf(Config);
  });

  it("should install an interceptor published by a bootstrap contributor", async () => {
    class Audit {
    }

    @RootModule({shared_providers: [], controllers: []})
    class Application {
    }

    addBootstrapContributors(Application, {
      after: [() => ({interceptors: [{provide: Audit, useValue: new Audit()}]})]
    });

    const {config} = await createModuleInjector(Application);
    const interceptors = config.interceptors ?? [];
    expect(interceptors.length).toBe(1);
    expect((interceptors[0] as any).provide).toBe(Audit);
  });

  it("should put the module injector on the class and seal it", async () => {
    @RootModule({shared_providers: [], controllers: []})
    class Bare {
    }
    const {moduleInjector} = await createModuleInjector(Bare);
    expect((Bare as any)["@typeix:moduleInjector"]).toBe(moduleInjector);
    expect(Object.isSealed(Bare)).toBe(true);
  });

  it("should reuse an injector that already exists", async () => {
    /** a second transport must not build a second application graph */
    @RootModule({shared_providers: [], controllers: []})
    class Bare {
    }
    const first = await createModuleInjector(Bare);
    const second = await createModuleInjector(Bare);
    expect(second.moduleInjector).toBe(first.moduleInjector);
  });

  it("should reuse the configuration published by the first call", async () => {
    @RootModule({shared_providers: [], controllers: []})
    class Bare {
    }
    const first = await createModuleInjector(Bare, {isMockServer: true});
    const second = await createModuleInjector(Bare, {useSyncInjector: true});
    /**
     * The injector is already built, so its published config stands: a later transport joining an
     * existing application must not rewrite what the routes were created with.
     */
    const injector: any = second.moduleInjector.getInjector(Bare);
    expect(injector.get(SERVER_CONFIG).isMockServer).toBe(true);
    expect(first.moduleInjector).toBe(second.moduleInjector);
  });

  it("should refuse a class that is not a root module", async () => {
    await expect(createModuleInjector(NotARootModule)).rejects.toThrow(/Server must be initialized on @RootModule/);
  });

  it("should leave pipeServer working exactly as before", async () => {
    @Controller({path: "/health"})
    class HealthController {
      @GET()
      read(): object {
        return {ok: true};
      }
    }
    @RootModule({shared_providers: [], controllers: [HealthController]})
    class Http {
    }
    const server = createServer();
    await pipeServer(server, Http);
    await new Promise<void>(resolve => server.listen(0, () => resolve()));
    try {
      const port = (server.address() as AddressInfo).port;
      const body = await new Promise<string>(resolve => {
        const request = require("http").request({port, path: "/health"}, (response: any) => {
          const chunks: Array<Buffer> = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => resolve(Buffer.concat(chunks).toString()));
        });
        request.end();
      });
      expect(JSON.parse(body)).toEqual({ok: true});
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
