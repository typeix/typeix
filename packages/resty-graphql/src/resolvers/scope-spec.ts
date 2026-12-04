import {createServer, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Inject, Injectable, Module, pipeServer, RootModule} from "@typeix/resty";
import {Injector} from "@typeix/di";
import {
  Field,
  ObjectType,
  pipeGraphQL,
  Query,
  Resolver,
  scopeOf
} from "../index";
import {REQUEST_SCOPE, RequestScope} from "./request-scope";

const created = {
  request: [] as Array<RequestScopedResolver>,
  singleton: [] as Array<SingletonResolver>,
  service: [] as Array<SharedService>
};

@Injectable()
class SharedService {
  constructor() {
    created.service.push(this);
  }

  id(): number {
    return created.service.indexOf(this);
  }
}

@ObjectType()
class Payload {
  @Field()
  instanceId: number;

  @Field()
  serviceId: number;
}

@Resolver()
class RequestScopedResolver {
  @Inject() private service: SharedService;

  constructor() {
    created.request.push(this);
  }

  @Query(() => Payload)
  requestScoped(): Payload {
    return {instanceId: created.request.indexOf(this), serviceId: this.service.id()};
  }
}

@Resolver(undefined, {scope: "singleton"})
class SingletonResolver {
  @Inject() private service: SharedService;

  constructor() {
    created.singleton.push(this);
  }

  @Query(() => Payload)
  singleton(): Payload {
    return {instanceId: created.singleton.indexOf(this), serviceId: this.service.id()};
  }
}

@Module({providers: [SharedService, RequestScopedResolver, SingletonResolver], controllers: []})
class AppModule {
}

@RootModule({shared_providers: [], controllers: [], imports: [AppModule]})
class Application {
}

function post(port: number, query: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({query});
    const request = httpRequest({
      port,
      path: "/graphql",
      method: "POST",
      headers: {"content-type": "application/json", "content-length": Buffer.byteLength(payload)}
    }, (response: IncomingMessage) => {
      const chunks: Array<Buffer> = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
    });
    request.on("error", reject);
    request.write(payload);
    request.end();
  });
}

describe("resolver scope", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;
  let moduleInjector: any;

  beforeAll(async () => {
    server = createServer();
    moduleInjector = await pipeServer(server, Application);
    await pipeGraphQL(server, Application, {path: "/graphql"});
    port = await new Promise<number>(resolve => server.listen(0, () => {
      resolve((server.address() as AddressInfo).port);
    }));
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it("should default to request scope", () => {
    expect(scopeOf({options: {}} as any)).toBe("request");
    expect(scopeOf({options: {scope: "singleton"}} as any)).toBe("singleton");
    expect(scopeOf({options: {scope: "request"}} as any)).toBe("request");
  });

  it("should create a resolver instance per request", async () => {
    const before = created.request.length;
    await post(port, "{ requestScoped { instanceId } }");
    await post(port, "{ requestScoped { instanceId } }");
    expect(created.request.length).toBe(before + 2);
    const first = await post(port, "{ requestScoped { instanceId } }");
    const second = await post(port, "{ requestScoped { instanceId } }");
    expect(first.data.requestScoped.instanceId).not.toBe(second.data.requestScoped.instanceId);
  });

  it("should keep a singleton resolver instance", async () => {
    const first = await post(port, "{ singleton { instanceId } }");
    const second = await post(port, "{ singleton { instanceId } }");
    expect(first.data.singleton.instanceId).toBe(second.data.singleton.instanceId);
    expect(created.singleton.length).toBe(1);
  });

  it("should keep injected services module scoped in both scopes", async () => {
    const first = await post(port, "{ requestScoped { serviceId } singleton { serviceId } }");
    const second = await post(port, "{ requestScoped { serviceId } singleton { serviceId } }");
    expect(first.data.requestScoped.serviceId).toBe(first.data.singleton.serviceId);
    expect(second.data.requestScoped.serviceId).toBe(first.data.requestScoped.serviceId);
    expect(created.service.length).toBe(1);
  });

  it("should create one child injector per request, not per field", async () => {
    const childrenBefore = moduleInjector.getInjector(AppModule).getChildren().length;
    await post(port, "{ requestScoped { instanceId } singleton { instanceId } }");
    await post(port, "{ requestScoped { instanceId } requestScoped2: requestScoped { instanceId } }");
    const childrenAfter = moduleInjector.getInjector(AppModule).getChildren().length;
    expect(childrenAfter).toBe(childrenBefore);
  });

  it("should detach and destroy the child injector after the response", async () => {
    const parent = moduleInjector.getInjector(AppModule);
    const baseline = parent.getChildren().length;
    await post(port, "{ requestScoped { instanceId } }");
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(parent.getChildren().length).toBe(baseline);
  });

  it("should construct providers at boot, which rules out request injection", async () => {
    /**
     * resty instantiates module providers eagerly, so a provider that injects the request
     * fails during pipeServer, before any graphql request exists
     */
    @Resolver()
    class BootDependent {
      @Inject() private request: IncomingMessage;

      @Query(() => Payload)
      boot(): Payload {
        return {instanceId: 0, serviceId: 0};
      }
    }
    @Module({providers: [BootDependent], controllers: []})
    class BootModule {
    }
    @RootModule({shared_providers: [], controllers: [], imports: [BootModule]})
    class BootApp {
    }
    const bootServer = createServer();
    await expect(pipeServer(bootServer, BootApp)).rejects.toThrow(/No provider IncomingMessage/);
  });

  it("should allow a controller declared resolver to inject the request", async () => {
    /**
     * controllers are not instantiated at boot, so this is the documented way to reach
     * request and response from a resolver
     */
    @ObjectType()
    class Echo {
      @Field()
      hasRequest: boolean;
    }
    @Resolver()
    class RequestAware {
      @Inject() private request: IncomingMessage;

      @Query(() => Echo)
      echo(): Echo {
        return {hasRequest: this.request instanceof IncomingMessage};
      }
    }
    @Module({providers: [], controllers: [RequestAware]})
    class EchoModule {
    }
    @RootModule({shared_providers: [], controllers: [], imports: [EchoModule]})
    class EchoApp {
    }
    const echoServer = createServer();
    await pipeServer(echoServer, EchoApp);
    await pipeGraphQL(echoServer, EchoApp, {path: "/graphql"});
    const echoPort = await new Promise<number>(resolve => echoServer.listen(0, () => {
      resolve((echoServer.address() as AddressInfo).port);
    }));
    const response = await post(echoPort, "{ echo { hasRequest } }");
    expect(response.data.echo.hasRequest).toBe(true);
    await new Promise<void>(resolve => echoServer.close(() => resolve()));
  });

  it("should guard against a destroyed scope", async () => {
    const scope = new RequestScope(moduleInjector, {}, {});
    scope.destroy();
    scope.destroy();
    await expect(scope.instanceOf({
      resolverClass: RequestScopedResolver,
      module: AppModule
    } as any)).rejects.toThrow(/request scope was already destroyed/);
  });

  it("should expose the scope on the context under a symbol", async () => {
    expect(typeof REQUEST_SCOPE).toBe("symbol");
    const seen: Array<any> = [];
    @ObjectType()
    class Marker {
      @Field()
      ok: boolean;
    }
    @Resolver()
    class ScopeProbe {
      @Query(() => Marker)
      probe(@Inject() injector: Injector): Marker {
        seen.push(injector);
        return {ok: true};
      }
    }
    @Module({providers: [ScopeProbe], controllers: []})
    class ProbeModule {
    }
    @RootModule({shared_providers: [], controllers: [], imports: [ProbeModule]})
    class ProbeApp {
    }
    const probeServer = createServer();
    await pipeServer(probeServer, ProbeApp);
    await pipeGraphQL(probeServer, ProbeApp, {path: "/graphql"});
    const probePort = await new Promise<number>(resolve => probeServer.listen(0, () => {
      resolve((probeServer.address() as AddressInfo).port);
    }));
    await post(probePort, "{ probe { ok } }");
    await post(probePort, "{ probe { ok } }");
    expect(seen.length).toBe(2);
    expect(seen[0]).not.toBe(seen[1]);
    await new Promise<void>(resolve => probeServer.close(() => resolve()));
  });
});
