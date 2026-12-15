import {join} from "path";
import {Server, credentials, loadPackageDefinition} from "@grpc/grpc-js";
import {loadSync} from "@grpc/proto-loader";
import {RootModule} from "@typeix/resty";
import {GrpcController} from "../decorators/controller";
import {Unary} from "../decorators/methods";
import {GrpcMessage} from "../decorators/params";
import {GrpcConfiguration} from "../decorators/configuration";
import {DEFAULT_LOADER_OPTIONS, loadProtos} from "../helpers/proto";
import {getGrpcDefinitions, validateDefinitions} from "../helpers/discovery";
import {createModuleInjector} from "@typeix/resty";
import {grpcServer, pipeGrpc, shutdownGrpc} from "../server/server";

const FIXTURES = join(__dirname, "..", "helpers", "fixtures");
const protos = loadProtos([join(FIXTURES, "hello.proto")], {}, FIXTURES);
const pkg: any = loadPackageDefinition(loadSync([join(FIXTURES, "hello.proto")], DEFAULT_LOADER_OPTIONS));

/** no shape decorators at all — the descriptor decides */
@GrpcController({service: "hello.HelloService"})
class InferredController {
  async sayHello(@GrpcMessage() request: {name: string}): Promise<{message: string}> {
    return {message: `inferred ${request.name}`};
  }

  async whoami(): Promise<{message: string}> {
    return {message: "inferred"};
  }
}

/** a decorated method wins, an undecorated sibling is still inferred */
@GrpcController({service: "hello.HelloService"})
class MixedController {
  @Unary()
  async sayHello(@GrpcMessage() request: {name: string}): Promise<{message: string}> {
    return {message: `decorated ${request.name}`};
  }

  async whoami(): Promise<{message: string}> {
    return {message: "inferred sibling"};
  }
}

@GrpcConfiguration({protoPath: [join(FIXTURES, "hello.proto")]})
@RootModule({shared_providers: [], controllers: [InferredController]})
class InferredApplication {
}

@GrpcConfiguration({protoPath: [join(FIXTURES, "hello.proto")]})
@RootModule({shared_providers: [], controllers: [MixedController]})
class MixedApplication {
}

function unary(client: any, method: string, request: any = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    client[method](request, (error: any, value: any) => error ? reject(error) : resolve(value));
  });
}

describe("inferMethods", () => {

  it("should refuse an undecorated controller when inference is off", async () => {
    /** the default: a method with no shape decorator is not an rpc handler */
    const {moduleInjector} = await createModuleInjector(InferredApplication);
    const {definitions} = getGrpcDefinitions(moduleInjector);
    expect(definitions[0].handlers).toHaveLength(0);
    expect(() => validateDefinitions(definitions, protos.services)).toThrow(/has no handler/);
  });

  it("should bind the methods the descriptor names when inference is on", async () => {
    const {moduleInjector} = await createModuleInjector(InferredApplication);
    const {definitions} = getGrpcDefinitions(moduleInjector);
    validateDefinitions(definitions, protos.services, {inferMethods: true});
    const shapes = definitions[0].handlers.map(item => `${String(item.propertyKey)}:${item.shape}:${String(item.rpc)}`);
    expect(shapes.sort()).toEqual(["sayHello:unary:SayHello", "whoami:unary:Whoami"]);
    expect(definitions[0].handlers.every(item => item.inferred === true)).toBe(true);
  });

  it("should keep a decorator in charge when both are present", async () => {
    const {moduleInjector} = await createModuleInjector(MixedApplication);
    const {definitions} = getGrpcDefinitions(moduleInjector);
    validateDefinitions(definitions, protos.services, {inferMethods: true});
    const sayHello = definitions[0].handlers.find(item => item.propertyKey === "sayHello")!;
    const whoami = definitions[0].handlers.find(item => item.propertyKey === "whoami")!;
    expect(sayHello.inferred).toBeUndefined();
    expect(whoami.inferred).toBe(true);
  });

  it("should refuse an rpc the controller does not implement at all", async () => {
    @GrpcController({service: "hello.HelloService"})
    class EmptyController {
      async unrelated(): Promise<void> {
        return undefined;
      }
    }
    @RootModule({shared_providers: [], controllers: [EmptyController]})
    class Empty {
    }
    const {moduleInjector} = await createModuleInjector(Empty);
    const {definitions} = getGrpcDefinitions(moduleInjector);
    /** inference binds only what exists, it never invents a method */
    expect(() => validateDefinitions(definitions, protos.services, {inferMethods: true}))
      .toThrow(/has no handler/);
  });
});

describe("inferMethods over a socket", () => {

  it("should serve an inferred rpc", async () => {
    const server = grpcServer({});
    const {port} = await pipeGrpc(server, InferredApplication, {inferMethods: true});
    const client = new pkg.hello.HelloService(`127.0.0.1:${port}`, credentials.createInsecure());
    try {
      await expect(unary(client, "SayHello", {name: "ada"})).resolves.toEqual({message: "inferred ada"});
      await expect(unary(client, "Whoami")).resolves.toEqual({message: "inferred"});
    } finally {
      client.close();
      await shutdownGrpc(server, {timeoutMs: 500});
    }
  });

  it("should serve a mixed controller", async () => {
    const server = grpcServer({});
    const {port} = await pipeGrpc(server, MixedApplication, {inferMethods: true});
    const client = new pkg.hello.HelloService(`127.0.0.1:${port}`, credentials.createInsecure());
    try {
      await expect(unary(client, "SayHello", {name: "ada"})).resolves.toEqual({message: "decorated ada"});
      await expect(unary(client, "Whoami")).resolves.toEqual({message: "inferred sibling"});
    } finally {
      client.close();
      await shutdownGrpc(server, {timeoutMs: 500});
    }
  });
});
