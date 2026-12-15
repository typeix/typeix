import {join} from "path";
import {credentials} from "@grpc/grpc-js";
import {loadSync} from "@grpc/proto-loader";
import {loadPackageDefinition} from "@grpc/grpc-js";
import {RootModule} from "@typeix/resty";
import {GrpcController, Unary, GrpcMessage, pipeGrpc, grpcServer, shutdownGrpc, GrpcConfiguration} from "@typeix/resty-grpc";
import {Cached, CacheDrop, CachingConfiguration} from "../index";
import {CacheHub} from "../hub";

/**
 * Caching a gRPC handler.
 *
 * A gRPC handler is reached through the same DI method interception as a service or a controller, so
 * this proves the claim holds on a second transport without the caching package knowing anything
 * about gRPC. `@typeix/resty-grpc` is a devDependency only.
 *
 * The proto fixture is this package's own copy rather than resty-grpc's, so the spec does not reach
 * into a sibling's `src` directory.
 */
describe("caching a gRPC handler", () => {

  let calls = 0;
  let drops = 0;

  @GrpcController({service: "cache.HelloService"})
  class HelloController {

    @Unary()
    @Cached("hello", {key: ([request]) => request.name})
    async sayHello(@GrpcMessage() request: {name: string}): Promise<{message: string}> {
      calls++;
      return {message: `Hello, ${request.name}`};
    }

    @Unary()
    @CacheDrop("hello", {key: ([request]) => request.name})
    async drop(@GrpcMessage() request: {name: string}): Promise<{message: string}> {
      drops++;
      return {message: `dropped-${request.name}`};
    }
  }

  @CachingConfiguration({
    stores: {primary: {type: "memory"}},
    policies: {hello: {store: "primary", ttl: 60}}
  })
  @GrpcConfiguration({protoPath: [join(__dirname, "fixtures", "cache.proto")]})
  @RootModule({shared_providers: [], controllers: [HelloController]})
  class Application {
  }

  let server: any;
  let port: number;
  let hub: CacheHub;
  const clients: Array<any> = [];

  beforeAll(async () => {
    server = grpcServer({});
    const result = await pipeGrpc(server, Application);
    port = result.port;
    hub = result.moduleInjector.getSharedInjector()!.get(CacheHub);
  });

  afterAll(async () => {
    for (const client of clients) {
      client.close();
    }
    await shutdownGrpc(server, {timeoutMs: 500});
  });

  beforeEach(() => {
    calls = 0;
    drops = 0;
    (hub.storeOf("primary") as any).clear();
  });

  const pkg: any = loadPackageDefinition(
    loadSync([join(__dirname, "fixtures", "cache.proto")], {keepCase: true, longs: String})
  );

  function call(method: string, request: any): Promise<any> {
    const client = new pkg.cache.HelloService(`127.0.0.1:${port}`, credentials.createInsecure());
    clients.push(client);
    return new Promise((resolve, reject) => {
      client[method](request, (error: any, value: any) => error ? reject(error) : resolve(value));
    });
  }

  it("should serve the second call from the cache", async () => {
    const first = await call("sayHello", {name: "typeix"});
    const second = await call("sayHello", {name: "typeix"});

    expect(first).toEqual({message: "Hello, typeix"});
    expect(second).toEqual({message: "Hello, typeix"});

    /** the handler ran once for two rpcs */
    expect(calls).toBe(1);
    expect(hub.stats().hits).toBe(1);
  });

  it("should keep two names apart", async () => {
    await call("sayHello", {name: "ana"});
    await call("sayHello", {name: "bo"});
    await call("sayHello", {name: "ana"});

    expect(calls).toBe(2);
  });

  it("should evict the entry through @CacheDrop", async () => {
    await call("sayHello", {name: "typeix"});
    expect(calls).toBe(1);

    const dropped = await call("drop", {name: "typeix"});

    expect(dropped).toEqual({message: "dropped-typeix"});
    expect(drops).toBe(1);

    await call("sayHello", {name: "typeix"});

    /** the entry is gone, so the handler runs again */
    expect(calls).toBe(2);
  });
});
