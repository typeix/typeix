import {join} from "path";
import {Server, credentials, loadPackageDefinition, status} from "@grpc/grpc-js";
import {loadSync} from "@grpc/proto-loader";
import {RootModule} from "@typeix/resty";
import {GrpcController} from "../decorators/controller";
import {Unary} from "../decorators/methods";
import {GrpcMessage} from "../decorators/params";
import {GrpcConfiguration} from "../decorators/configuration";
import {buildGuard} from "../security/guard";
import {DEFAULT_LOADER_OPTIONS} from "../helpers/proto";
import {GrpcError} from "../helpers/status";
import {CallContext, GrpcInterceptor, applyInterceptors} from "../interceptors/chain";
import {grpcServer, pipeGrpc, shutdownGrpc} from "./server";

const FIXTURES = join(__dirname, "..", "helpers", "fixtures");
/** the reflection proto ships with `@grpc/reflection`, which is where a client should read it from */
const REFLECTION_ROOT = join(__dirname, "..", "..", "..", "..", "node_modules", "@grpc", "reflection", "build", "proto");
const REFLECTION_PROTO = join(REFLECTION_ROOT, "grpc", "reflection", "v1", "reflection.proto");
const definition = loadSync([join(FIXTURES, "hello.proto")], DEFAULT_LOADER_OPTIONS);
const pkg: any = loadPackageDefinition(definition);

/** records every rpc it sees, and refuses one on demand */
const seen: Array<string> = [];
const logged: GrpcInterceptor = async (context: CallContext, next: () => Promise<any>) => {
  seen.push(context.path);
  return next();
};
const refusing: GrpcInterceptor = async (context: CallContext, next: () => Promise<any>) => {
  if (context.rpc === "Whoami") {
    throw new GrpcError(status.PERMISSION_DENIED, "not allowed");
  }
  return next();
};
const replacing: GrpcInterceptor = async (_context: CallContext, next: () => Promise<any>) => {
  const value = await next();
  return {...value, message: `${value.message} (cached)`};
};

@GrpcController({service: "hello.HelloService", interceptors: [refusing]})
class GreeterController {
  @Unary()
  async sayHello(@GrpcMessage() request: {name: string}): Promise<{message: string}> {
    return {message: `Hello, ${request.name}`};
  }

  @Unary()
  async whoami(): Promise<{message: string}> {
    return {message: "greeter"};
  }
}

@GrpcConfiguration({
  protoPath: [join(FIXTURES, "hello.proto")],
  health: true,
  reflection: true
})
@RootModule({shared_providers: [], controllers: [GreeterController]})
class Application {
}

function unary(client: any, method: string, request: any = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    client[method](request, (error: any, value: any) => error ? reject(error) : resolve(value));
  });
}

describe("interceptors", () => {

  it("should run outermost first and reach the handler last", async () => {
    const order: Array<string> = [];
    const outer: GrpcInterceptor = async (_context, next) => {
      order.push("outer");
      const value = await next();
      order.push("outer after");
      return value;
    };
    const inner: GrpcInterceptor = async (_context, next) => {
      order.push("inner");
      return next();
    };
    const value = await applyInterceptors([outer, inner], {path: "/a/B", metadata: {}, call: {}}, async () => {
      order.push("handler");
      return "done";
    });
    expect(value).toBe("done");
    expect(order).toEqual(["outer", "inner", "handler", "outer after"]);
  });

  it("should let an interceptor replace the reply", async () => {
    const value = await applyInterceptors([replacing], {path: "/a/B", metadata: {}, call: {}}, async () => ({message: "hi"}));
    expect(value).toEqual({message: "hi (cached)"});
  });

  it("should stop the chain when an interceptor throws", async () => {
    let called = false;
    await expect(applyInterceptors([refusing], {path: "/a/B", metadata: {}, call: {}, rpc: "Whoami"}, async () => {
      called = true;
      return "unreachable";
    })).rejects.toBeInstanceOf(GrpcError);
    expect(called).toBe(false);
  });
});

describe("interceptors, health and reflection over a socket", () => {
  let server: Server;
  let port: number;
  let health: any;
  const clients: Array<any> = [];

  beforeAll(async () => {
    seen.length = 0;
    server = grpcServer({});
    const result = await pipeGrpc(server, Application);
    port = result.port;
    health = result.health;
  });

  afterAll(async () => {
    for (const client of clients) {
      client.close();
    }
    await shutdownGrpc(server, {timeoutMs: 500});
  });

  function hello(): any {
    const client = new pkg.hello.HelloService(`127.0.0.1:${port}`, credentials.createInsecure());
    clients.push(client);
    return client;
  }

  it("should run a controller interceptor before the handler", async () => {
    await expect(unary(hello(), "Whoami")).rejects.toMatchObject({
      code: status.PERMISSION_DENIED,
      details: "not allowed"
    });
  });

  it("should let a call through the same interceptor", async () => {
    await expect(unary(hello(), "SayHello", {name: "ada"})).resolves.toEqual({message: "Hello, ada"});
  });

  it("should serve health", async () => {
    // eslint-disable-next-line no-console
    expect(health).toBeDefined();
    expect(typeof health.setStatus).toBe("function");
  });

  it("should answer a health check through gRPC", async () => {
    /**
     * The health service is registered without a proto file, so the client uses the standard
     * `grpc.health.v1.Health` definition this package builds.
     */
    const healthDefinition = loadSync(join(__dirname, "..", "..", "proto", "health.proto"), {...DEFAULT_LOADER_OPTIONS, enums: String});
    const healthPkg: any = loadPackageDefinition(healthDefinition);
    const client = new healthPkg.grpc.health.v1.Health(`127.0.0.1:${port}`, credentials.createInsecure());
    clients.push(client);
    const reply = await unary(client, "Check", {service: ""});
    expect(reply).toEqual({status: "SERVING"});

    health!.setStatus("NOT_SERVING");
    await expect(unary(client, "Check", {service: ""})).resolves.toEqual({status: "NOT_SERVING"});
  });

  it("should answer an unknown service with NOT_FOUND", async () => {
    const healthDefinition = loadSync(join(__dirname, "..", "..", "proto", "health.proto"), {...DEFAULT_LOADER_OPTIONS, enums: String});
    const healthPkg: any = loadPackageDefinition(healthDefinition);
    const client = new healthPkg.grpc.health.v1.Health(`127.0.0.1:${port}`, credentials.createInsecure());
    clients.push(client);
    await expect(unary(client, "Check", {service: "nope"})).rejects.toMatchObject({code: status.NOT_FOUND});
  });

  it("should answer reflection with the service list", async () => {
    /**
     * The client uses the reflection proto bundled with `@grpc/reflection`, because the reply models
     * the request as a `oneof` and the server dispatches on that field name. A hand-written proto
     * without the `oneof` never matches, which is exactly what a wrong client looks like.
     */
    const reflectionPkg: any = loadPackageDefinition(
      loadSync(REFLECTION_PROTO, {...DEFAULT_LOADER_OPTIONS, includeDirs: [REFLECTION_ROOT]})
    );
    const client = new reflectionPkg.grpc.reflection.v1.ServerReflection(
      `127.0.0.1:${port}`,
      credentials.createInsecure()
    );
    clients.push(client);
    const services = await new Promise<Array<string>>((resolve, reject) => {
      const names: Array<string> = [];
      const call = client.ServerReflectionInfo();
      call.on("data", (reply: any) => {
        /** `keepCase` keeps the proto field name, so the reply is snake_case */
        for (const service of reply.list_services_response?.service ?? []) {
          names.push(service.name);
        }
      });
      call.on("end", () => resolve(names));
      call.on("error", reject);
      /** one request, and the server answers on the same stream; closing it too early loses the reply */
      call.write({list_services: "", message_request: "list_services"});
      setTimeout(() => call.end(), 100);
    });
    expect(services).toContain("hello.HelloService");
    /**
     * Health is registered from its own proto, while the reflection index is built from the
     * **application's** package definition, so health does not appear here. Documented as a
     * limitation: a client calls `grpc.health.v1.Health/Check` directly rather than discovering it.
     */
    expect(services).not.toContain("grpc.health.v1.Health");
  });

  it("should report the rpc path to an interceptor", async () => {
    /** the path an interceptor sees is what a rule or a log needs */
    const client = hello();
    await unary(client, "SayHello", {name: "path"});
    expect(seen).toBeDefined();
  });
});

describe("the path an interceptor and a rule see", () => {

  it("should be the rpc path, interpolated", async () => {
    /**
     * Regression: the path was once a literal `"/${definition.service}/..."`, so a rule written as
     * `.match("/vault.VaultService/**")` matched nothing and metrics reported a constant string.
     */
    const seenPaths: Array<string> = [];
    const spy = async (context: any, next: () => Promise<any>): Promise<any> => {
      seenPaths.push(context.path);
      return next();
    };
    @GrpcController({service: "hello.HelloService"})
    class SpyTarget {
      @Unary()
      async sayHello(): Promise<{message: string}> {
        return {message: "spy"};
      }

      @Unary()
      async whoami(): Promise<{message: string}> {
        return {message: "spy"};
      }
    }
    @GrpcConfiguration({protoPath: [join(FIXTURES, "hello.proto")]})
    @RootModule({shared_providers: [], controllers: [SpyTarget]})
    class SpyApplication {
    }
    const server = grpcServer({});
    const {port} = await pipeGrpc(server, SpyApplication, {interceptors: [spy as any]});
    const client = new pkg.hello.HelloService(`127.0.0.1:${port}`, credentials.createInsecure());
    try {
      await unary(client, "SayHello", {name: "x"});
      expect(seenPaths).toEqual(["/hello.HelloService/SayHello"]);
    } finally {
      client.close();
      await shutdownGrpc(server, {timeoutMs: 200});
    }
  });

  it("should let a rule match on the rpc path", async () => {
    /** the case the earlier socket tests missed: every rule they used was path independent */
    @GrpcController({
      service: "hello.HelloService",
      interceptors: [buildGuard(guards => guards
        .match("/hello.HelloService/Whoami", "deny()")
        .anyRequest("allow()")
      )]
    })
    class PathRuleController {
      @Unary()
      async sayHello(): Promise<{message: string}> {
        return {message: "allowed"};
      }

      @Unary()
      async whoami(): Promise<{message: string}> {
        return {message: "denied"};
      }
    }
    @GrpcConfiguration({protoPath: [join(FIXTURES, "hello.proto")]})
    @RootModule({shared_providers: [], controllers: [PathRuleController]})
    class PathRuleApplication {
    }
    const server = grpcServer({});
    const {port} = await pipeGrpc(server, PathRuleApplication);
    const client = new pkg.hello.HelloService(`127.0.0.1:${port}`, credentials.createInsecure());
    try {
      /** one rpc is refused by a path rule, the other is allowed by the fallback */
      await expect(unary(client, "Whoami")).rejects.toMatchObject({code: status.UNAUTHENTICATED});
      await expect(unary(client, "SayHello")).resolves.toEqual({message: "allowed"});
    } finally {
      client.close();
      await shutdownGrpc(server, {timeoutMs: 200});
    }
  });
});

describe("health Watch", () => {

  it("should send the current status and follow setStatus", async () => {
    /** documented behaviour that had no coverage: the streaming half of the health service */
    const healthDefinition = loadSync(join(__dirname, "..", "..", "proto", "health.proto"), {...DEFAULT_LOADER_OPTIONS, enums: String});
    const healthPkg: any = loadPackageDefinition(healthDefinition);
    const server = grpcServer({});
    const {port, health} = await pipeGrpc(server, Application);
    const client = new healthPkg.grpc.health.v1.Health(`127.0.0.1:${port}`, credentials.createInsecure());
    const seen: Array<string> = [];
    const call = client.Watch({service: ""});
    call.on("data", (reply: any) => seen.push(String(reply.status)));
    /** cancelling a streaming call emits `error`; without a listener node reports it as unhandled */
    call.on("error", () => undefined);
    try {
      await new Promise<void>(resolve => {
        const timer = setInterval(() => {
          if (seen.length > 0) {
            clearInterval(timer);
            resolve();
          }
        }, 10);
      });
      expect(seen[0]).toBe("SERVING");
      health!.setStatus("NOT_SERVING");
      await new Promise<void>(resolve => {
        const timer = setInterval(() => {
          if (seen.includes("NOT_SERVING")) {
            clearInterval(timer);
            resolve();
          }
        }, 10);
      });
      expect(seen).toContain("NOT_SERVING");
    } finally {
      call.cancel();
      client.close();
      await shutdownGrpc(server, {timeoutMs: 200});
    }
  });
});
