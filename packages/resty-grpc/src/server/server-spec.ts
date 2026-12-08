import {join} from "path";
import {
  ChannelCredentials,
  Metadata,
  Server,
  credentials as channelCredentials,
  loadPackageDefinition,
  status
} from "@grpc/grpc-js";
import {loadSync} from "@grpc/proto-loader";
import {Inject, Injectable, RootModule} from "@typeix/resty";
import {GrpcController} from "../decorators/controller";
import {BidiStream, ClientStream, ServerStream, Unary} from "../decorators/methods";
import {GrpcCall, GrpcMessage, GrpcMessages, GrpcMetadata, GrpcMetadataValue} from "../decorators/params";
import {GrpcConfiguration} from "../decorators/configuration";
import {GrpcError} from "../helpers/status";
import {DEFAULT_LOADER_OPTIONS} from "../helpers/proto";
import {grpcServer, pipeGrpc, shutdownGrpc} from "./server";

const FIXTURES = join(__dirname, "..", "helpers", "fixtures");

@Injectable()
class GreetingService {
  of(name: string): string {
    return `Hello, ${name}`;
  }
}

@GrpcController({service: "hello.HelloService"})
class GreeterController {
  @Inject() greeting: GreetingService;

  @Unary()
  async sayHello(
    @GrpcMessage() request: {name: string},
    @GrpcMetadataValue("x-tenant") tenant: string | undefined
  ): Promise<{message: string}> {
    if (request.name === "throw") {
      throw new Error("database refused the connection to 10.0.0.4");
    }
    if (request.name === "missing") {
      throw new GrpcError(status.NOT_FOUND, "no such person");
    }
    return {message: `${this.greeting.of(request.name)}${tenant === undefined ? "" : ` (${tenant})`}`};
  }

  @Unary()
  async whoami(@GrpcMetadata() metadata: Metadata): Promise<{message: string}> {
    return {message: `${(metadata.get("user-agent")[0] ?? "").toString().slice(0, 20)}`};
  }
}

@GrpcController({service: "vault.VaultService"})
class VaultController {
  @Unary()
  async stats(): Promise<{files: number; bytes: number}> {
    return {files: 2, bytes: 20};
  }

  @ClientStream()
  async upload(@GrpcMessages() chunks: AsyncIterable<{data: Buffer}>): Promise<{id: string; size: number}> {
    let size = 0;
    for await (const chunk of chunks) {
      size += chunk.data.length;
    }
    return {id: "uploaded", size};
  }

  @ServerStream()
  async *download(): AsyncIterable<{data: Buffer}> {
    yield {data: Buffer.from("one")};
    yield {data: Buffer.from("two")};
  }

  @ServerStream()
  async *failing(): AsyncIterable<{data: Buffer}> {
    yield {data: Buffer.from("before")};
    throw new GrpcError(status.ABORTED, "stopped half way");
  }

  @BidiStream()
  sync(@GrpcCall() call: any): void {
    call.on("data", (change: {path: string}) => call.write({path: `${change.path}!`}));
    call.on("end", () => call.end());
  }
}

@GrpcConfiguration({
  protoPath: [join(FIXTURES, "hello.proto"), join(FIXTURES, "vault.proto")],
  credentials: {mode: "insecure"}
})
@RootModule({shared_providers: [GreetingService], controllers: [GreeterController, VaultController]})
class Application {
}

const definition = loadSync([join(FIXTURES, "hello.proto"), join(FIXTURES, "vault.proto")], DEFAULT_LOADER_OPTIONS);
const pkg: any = loadPackageDefinition(definition);

/**
 * Promisified unary call.
 * @param client the service client
 * @param method the rpc
 * @param request the message
 * @param metadata optional metadata
 */
function unary(client: any, method: string, request: any = {}, metadata?: Metadata): Promise<any> {
  return new Promise((resolve, reject) => {
    const args: Array<any> = [request];
    if (metadata !== undefined) {
      args.push(metadata);
    }
    args.push((error: any, value: any) => error === null || error === undefined ? resolve(value) : reject(error));
    client[method](...args);
  });
}

describe("resty-grpc over a real socket", () => {
  let server: Server;
  let port: number;
  let clients: Array<any> = [];

  beforeAll(async () => {
    server = grpcServer({});
    const result = await pipeGrpc(server, Application);
    port = result.port;
  });

  afterAll(async () => {
    for (const client of clients) {
      client.close();
    }
    await shutdownGrpc(server, {timeoutMs: 1000});
  });

  function services(): {hello: any; vault: any} {
    const hello = new pkg.hello.HelloService(`127.0.0.1:${port}`, channelCredentials.createInsecure());
    const vault = new pkg.vault.VaultService(`127.0.0.1:${port}`, channelCredentials.createInsecure());
    clients.push(hello, vault);
    return {hello, vault};
  }

  it("should bind an ephemeral port", () => {
    expect(port).toBeGreaterThan(0);
  });

  it("should answer a unary rpc through DI", async () => {
    const {hello} = services();
    await expect(unary(hello, "SayHello", {name: "ada"})).resolves.toEqual({message: "Hello, ada"});
  });

  it("should inject a metadata value", async () => {
    const {hello} = services();
    const metadata = new Metadata();
    metadata.set("x-tenant", "acme");
    await expect(unary(hello, "SayHello", {name: "ada"}, metadata)).resolves.toEqual({message: "Hello, ada (acme)"});
  });

  it("should inject the metadata object", async () => {
    const {hello} = services();
    const reply = await unary(hello, "Whoami");
    expect(reply.message.length).toBeGreaterThan(0);
  });

  it("should pass a GrpcError status through unmasked", async () => {
    const {hello} = services();
    await expect(unary(hello, "SayHello", {name: "missing"})).rejects.toMatchObject({
      code: status.NOT_FOUND,
      details: "no such person"
    });
  });

  it("should mask an unexpected throw by default", async () => {
    /** the message would otherwise leak an internal address */
    const {hello} = services();
    await expect(unary(hello, "SayHello", {name: "throw"})).rejects.toMatchObject({
      code: status.UNKNOWN,
      details: "Internal error"
    });
  });

  it("should serve a unary rpc of the second service", async () => {
    const {vault} = services();
    /**
     * `int64` arrives as a **string**: `longs: String` is the documented loader default, because a
     * `Long` object serializes to `{low, high, unsigned}` in JSON, which no client expects.
     */
    await expect(unary(vault, "Stats")).resolves.toEqual({files: "2", bytes: "20"});
  });

  it("should consume a client stream", async () => {
    const {vault} = services();
    const reply = await new Promise<any>((resolve, reject) => {
      const call = vault.Upload((error: any, value: any) => error ? reject(error) : resolve(value));
      call.write({data: Buffer.from("12345")});
      call.write({data: Buffer.from("67890")});
      call.end();
    });
    expect(reply).toEqual({id: "uploaded", size: "10"});
  });

  it("should serve a server stream", async () => {
    const {vault} = services();
    const items = await new Promise<Array<any>>((resolve, reject) => {
      const received: Array<any> = [];
      const call = vault.Download({id: "x"});
      call.on("data", (item: any) => received.push(item.data.toString("utf8")));
      call.on("end", () => resolve(received));
      call.on("error", reject);
    });
    expect(items).toEqual(["one", "two"]);
  });

  it("should keep the items sent before a stream error", async () => {
    /** a throw mid-iteration keeps what was written, then sets the status */
    const {vault} = services();
    const outcome = await new Promise<{items: Array<string>; code?: number; details?: string}>((resolve) => {
      const items: Array<string> = [];
      const call = vault.Failing({id: "z"});
      call.on("data", (item: any) => items.push(item.data.toString("utf8")));
      call.on("error", (error: any) => resolve({items, code: error.code, details: error.details}));
    });
    expect(outcome.items).toEqual(["before"]);
    expect(outcome.code).toBe(status.ABORTED);
    expect(outcome.details).toBe("stopped half way");
  });

  it("should run a bidirectional stream", async () => {
    const {vault} = services();
    const items = await new Promise<Array<string>>((resolve, reject) => {
      const received: Array<string> = [];
      const call = vault.Sync();
      call.on("data", (item: any) => received.push(item.path));
      call.on("end", () => resolve(received));
      call.on("error", reject);
      call.write({path: "a"});
      call.end();
    });
    expect(items).toEqual(["a!"]);
  });

  it("should give each concurrent call its own controller instance", async () => {
    /** per call, not per connection: gRPC multiplexes many calls over one socket */
    const {hello} = services();
    const replies = await Promise.all([
      unary(hello, "SayHello", {name: "one"}),
      unary(hello, "SayHello", {name: "two"}),
      unary(hello, "SayHello", {name: "three"})
    ]);
    expect(replies.map(item => item.message)).toEqual(["Hello, one", "Hello, two", "Hello, three"]);
  });
});
