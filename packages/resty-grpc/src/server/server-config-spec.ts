import {join} from "path";
import {Server, credentials, loadPackageDefinition} from "@grpc/grpc-js";
import {loadSync} from "@grpc/proto-loader";
import {RootModule} from "@typeix/resty";
import {GrpcController} from "../decorators/controller";
import {Unary} from "../decorators/methods";
import {GrpcMessage} from "../decorators/params";
import {GrpcConfiguration} from "../decorators/configuration";
import {DEFAULT_LOADER_OPTIONS} from "../helpers/proto";
import {grpcServer, pipeGrpc, serverOptions, shutdownGrpc} from "./server";

const FIXTURES = join(__dirname, "..", "helpers", "fixtures");
const definition = loadSync([join(FIXTURES, "hello.proto")], DEFAULT_LOADER_OPTIONS);
const pkg: any = loadPackageDefinition(definition);

@GrpcController({service: "hello.HelloService"})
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

@GrpcConfiguration({protoPath: [join(FIXTURES, "hello.proto")]})
@RootModule({shared_providers: [], controllers: [GreeterController]})
class Application {
}

@RootModule({shared_providers: [], controllers: []})
class Undeclared {
}

function unary(client: any, method: string, request: any = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    client[method](request, (error: any, value: any) => error ? reject(error) : resolve(value));
  });
}

describe("pipeGrpc configuration and lifecycle", () => {

  it("should refuse a missing protoPath", async () => {
    await expect(pipeGrpc(new Server(), Undeclared)).rejects
      .toThrow(/@GrpcConfiguration: protoPath is required/);
  });

  it("should accept protoPath as an argument when the class has no decorator", async () => {
    @GrpcController({service: "hello.HelloService"})
    class BareController {
      @Unary()
      async sayHello(): Promise<{message: string}> {
        return {message: "bare"};
      }

      @Unary()
      async whoami(): Promise<{message: string}> {
        return {message: "bare"};
      }
    }
    @RootModule({shared_providers: [], controllers: [BareController]})
    class Bare {
    }
    const server = grpcServer({});
    const {port} = await pipeGrpc(server, Bare, {protoPath: [join(FIXTURES, "hello.proto")], port: 0});
    expect(port).toBeGreaterThan(0);
    await shutdownGrpc(server, {timeoutMs: 200});
  });

  it("should report an option that cannot reach the server", async () => {
    /** `Server` has no setOptions; the option has to be passed at construction */
    await expect(pipeGrpc(new Server(), Application, {maxReceiveMessageLength: 1024})).rejects
      .toThrow(/grpc.max_receive_message_length must be passed to the Server constructor/);
  });

  it("should accept the same option when the server was built with grpcServer", async () => {
    const server = grpcServer({maxReceiveMessageLength: 1024});
    const {port} = await pipeGrpc(server, Application);
    expect(port).toBeGreaterThan(0);
    await shutdownGrpc(server, {timeoutMs: 200});
  });

  it("should accept a server built by hand with serverOptions", async () => {
    /**
     * The construction the error message itself recommends. grpc-js keeps the options on
     * `Server#options`, so the check reads them rather than trusting a marker only `grpcServer`
     * sets - otherwise it would reject a server that genuinely has the options applied.
     */
    const server = new Server(serverOptions({maxReceiveMessageLength: 1024}));
    const {port} = await pipeGrpc(server, Application);
    expect(port).toBeGreaterThan(0);
    await shutdownGrpc(server, {timeoutMs: 200});
  });

  it("should take the TLS path when credentials are given", async () => {
    /**
     * A working handshake needs a real key/cert pair, which a fixture would have to carry and which
     * expires. What this package owns is the **branch**: `mode: "tls"` must build TLS credentials, not
     * silently fall back to insecure. Invalid material therefore has to fail, not bind in the clear.
     */
    @GrpcConfiguration({
      protoPath: [join(FIXTURES, "hello.proto")],
      credentials: {mode: "tls", key: "not-a-key", cert: "not-a-cert"}
    })
    @RootModule({shared_providers: [], controllers: [GreeterController]})
    class TlsApplication {
    }
    const server = grpcServer({});
    await expect(pipeGrpc(server, TlsApplication)).rejects.toBeDefined();
  });

  it("should bind the requested port", async () => {
    /** an ephemeral port chosen by the OS, then requested explicitly */
    const first = grpcServer({});
    const {port} = await pipeGrpc(first, Application);
    await shutdownGrpc(first, {timeoutMs: 200});
    const second = grpcServer({});
    const result = await pipeGrpc(second, Application, {port});
    expect(result.port).toBe(port);
    await shutdownGrpc(second, {timeoutMs: 200});
  });

  it("should refuse a port already in use", async () => {
    const first = grpcServer({});
    const {port} = await pipeGrpc(first, Application);
    try {
      await expect(pipeGrpc(grpcServer({}), Application, {port})).rejects.toBeDefined();
    } finally {
      await shutdownGrpc(first, {timeoutMs: 200});
    }
  });

  it("should resolve shutdown even when nothing is in flight", async () => {
    const server = grpcServer({});
    await pipeGrpc(server, Application);
    await expect(shutdownGrpc(server, {timeoutMs: 50})).resolves.toBeUndefined();
  });
});

describe("serverOptions", () => {

  it("should be empty when nothing is configured", () => {
    expect(serverOptions({})).toEqual({});
  });

  it("should map every transport option", () => {
    expect(serverOptions({
      maxReceiveMessageLength: 1,
      maxSendMessageLength: 2,
      maxConcurrentCallsPerConnection: 3,
      keepalive: {timeMs: 4, timeoutMs: 5, permitWithoutCalls: true}
    })).toEqual({
      "grpc.max_receive_message_length": 1,
      "grpc.max_send_message_length": 2,
      "grpc.max_concurrent_streams": 3,
      "grpc.keepalive_time_ms": 4,
      "grpc.keepalive_timeout_ms": 5,
      "grpc.keepalive_permit_without_calls": 1
    });
  });

  it("should encode a disabled permitWithoutCalls as 0", () => {
    expect(serverOptions({keepalive: {permitWithoutCalls: false}}))
      .toEqual({"grpc.keepalive_permit_without_calls": 0});
  });
});
