import {join} from "path";
import {Metadata, Server, credentials as channelCredentials, loadPackageDefinition} from "@grpc/grpc-js";
import {loadSync} from "@grpc/proto-loader";
import {Inject, Injectable, RootModule} from "@typeix/resty";
import {
  GrpcConfiguration,
  GrpcController,
  GrpcMessage,
  GrpcMetadataValue,
  Unary,
  grpcServer,
  pipeGrpc,
  shutdownGrpc
} from "@typeix/resty-grpc";
import {waitFor} from "../helpers/http";
import {barrier, Barrier} from "../helpers/synchronization";

const FIXTURES = join(__dirname, "..", "helpers", "fixtures");
const definition = loadSync([join(FIXTURES, "hello.proto")], {
  keepCase: true,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true
});
const pkg: any = loadPackageDefinition(definition);

let callInstances = 0;
let callGate: Barrier | undefined;
const callRecords: Array<{name: string; tenant: string; instanceId: number; stateTenant: string}> = [];

@Injectable()
class CallState {
  tenant = "";
}

@GrpcController({service: "hello.HelloService", providers: [CallState]})
class IsolationGrpcController {
  @Inject() state: CallState;
  readonly instanceId = ++callInstances;

  @Unary()
  async sayHello(
    @GrpcMessage() request: {name: string},
    @GrpcMetadataValue("x-tenant") tenant: string | undefined
  ): Promise<{message: string}> {
    if (request.name === "throw") {
      throw new Error("grpc handler failed");
    }
    this.state.tenant = tenant ?? "";
    if (callGate !== undefined) {
      await callGate.wait();
    }
    callRecords.push({
      name: request.name,
      tenant: tenant ?? "",
      instanceId: this.instanceId,
      stateTenant: this.state.tenant
    });
    return {message: `${request.name}|${tenant ?? ""}|${this.instanceId}|${this.state.tenant}`};
  }
}

@GrpcConfiguration({
  protoPath: [join(FIXTURES, "hello.proto")],
  credentials: {mode: "insecure"},
  errorMasking: "message"
})
@RootModule({shared_providers: [], controllers: [IsolationGrpcController]})
class GrpcApplication {
}

interface BootedGrpc {
  server: Server;
  port: number;
  client: any;
  unary(method: string, request: any, metadata?: Metadata): Promise<any>;
  close(): Promise<void>;
}

async function bootGrpc(): Promise<BootedGrpc> {
  const server = grpcServer({});
  const {port} = await pipeGrpc(server, GrpcApplication);
  const client = new pkg.hello.HelloService(`127.0.0.1:${port}`, channelCredentials.createInsecure());
  return {
    server,
    port,
    client,
    unary(method: string, request: any, metadata?: Metadata): Promise<any> {
      return new Promise((resolve, reject) => {
        const args: Array<any> = [request];
        if (metadata !== undefined) {
          args.push(metadata);
        }
        args.push((error: any, value: any) => error === null || error === undefined ? resolve(value) : reject(error));
        client[method](...args);
      });
    },
    async close() {
      client.close();
      await shutdownGrpc(server, {timeoutMs: 1000});
    }
  };
}

describe("gRPC transport isolation", () => {

  beforeEach(() => {
    callInstances = 0;
    callRecords.length = 0;
    callGate = undefined;
  });

  it("should create a fresh controller and provider per call", async () => {
    const booted = await bootGrpc();
    try {
      const first = await booted.unary("SayHello", {name: "ada"});
      const second = await booted.unary("SayHello", {name: "grace"});
      expect(first.message).toMatch(/^ada\|\|\d+\|$/);
      expect(second.message).toMatch(/^grace\|\|\d+\|$/);
      expect(first.message.split("|")[2]).not.toBe(second.message.split("|")[2]);
      expect(callInstances).toBe(2);
    } finally {
      await booted.close();
    }
  });

  it("should isolate concurrent calls with their own metadata values", async () => {
    const booted = await bootGrpc();
    const count = 20;
    callGate = barrier(count);
    try {
      const responses = await Promise.all(Array.from({length: count}, (_, index) => {
        const metadata = new Metadata();
        metadata.set("x-tenant", `tenant-${index}`);
        return booted.unary("SayHello", {name: `user-${index}`}, metadata)
          .then(response => ({index, response}));
      }));
      const instanceIds = new Set<string>();
      for (const {index, response} of responses) {
        const [name, tenant, instanceId] = response.message.split("|");
        expect(name).toBe(`user-${index}`);
        expect(tenant).toBe(`tenant-${index}`);
        instanceIds.add(instanceId);
      }
      expect(instanceIds.size).toBe(count);
      expect(callInstances).toBe(count);
      expect(callRecords.length).toBe(count);
      for (const record of callRecords) {
        expect(record.stateTenant).toBe(record.tenant);
      }
    } finally {
      callGate = undefined;
      await booted.close();
    }
  });

  it("should keep serving calls after a handler throws", async () => {
    const booted = await bootGrpc();
    try {
      await expect(booted.unary("SayHello", {name: "throw"})).rejects.toBeDefined();
      const after = await booted.unary("SayHello", {name: "after"});
      expect(after.message.startsWith("after|")).toBe(true);
    } finally {
      await booted.close();
    }
  });

  it("should stop accepting calls after shutdownGrpc", async () => {
    const booted = await bootGrpc();
    await booted.close();
    await expect(booted.unary("SayHello", {name: "late"})).rejects.toBeDefined();
    await waitFor(() => true);
  });
});
