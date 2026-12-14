import {join} from "path";
import {ChannelCredentials, Server, credentials as channelCredentials, loadPackageDefinition} from "@grpc/grpc-js";
import {loadSync} from "@grpc/proto-loader";
import {Injectable, RootModule, TELEMETRY} from "@typeix/resty";
import {GrpcController} from "../decorators/controller";
import {Unary} from "../decorators/methods";
import {GrpcMessage} from "../decorators/params";
import {GrpcConfiguration} from "../decorators/configuration";
import {DEFAULT_LOADER_OPTIONS} from "../helpers/proto";
import {grpcServer, pipeGrpc, shutdownGrpc} from "./server";

const FIXTURES = join(__dirname, "..", "helpers", "fixtures");

function collector(): {spans: Array<any>; telemetry: any} {
  const spans: Array<any> = [];
  let counter = 0;
  return {
    spans,
    telemetry: {
      startSpan(name: string, options: any): any {
        const id = ++counter;
        const span: any = {
          id,
          name,
          options,
          attributes: {...(options?.attributes ?? {})},
          status: undefined,
          exception: undefined,
          ended: false,
          context(): {value: {spanId: string}} {
            return {value: {spanId: `span-${id}`}};
          },
          setAttribute(key: string, value: any): void {
            span.attributes[key] = value;
          },
          recordException(error: unknown): void {
            span.exception = error;
          },
          setStatus(status: any): void {
            span.status = status;
          },
          end(): void {
            span.ended = true;
          }
        };
        spans.push(span);
        return span;
      }
    }
  };
}

describe("grpc telemetry", () => {

  it("should create a server span for each rpc call", async () => {
    const fake = collector();

    @Injectable()
    class GreetingService {
      of(name: string): string {
        return `Hello, ${name}`;
      }
    }

    @GrpcController({service: "hello.HelloService"})
    class TracedGreeterController {
      @Unary()
      async sayHello(@GrpcMessage() request: {name: string}): Promise<{message: string}> {
        return {message: `traced ${request.name}`};
      }
    }

    @GrpcConfiguration({
      protoPath: [join(FIXTURES, "hello.proto"), join(FIXTURES, "vault.proto")],
      credentials: {mode: "insecure"},
      partialServices: true
    })
    @RootModule({
      shared_providers: [GreetingService, {provide: TELEMETRY, useValue: fake.telemetry}],
      controllers: [TracedGreeterController]
    })
    class Application {
    }

    const definition = loadSync(
      [join(FIXTURES, "hello.proto"), join(FIXTURES, "vault.proto")],
      DEFAULT_LOADER_OPTIONS
    );
    const pkg: any = loadPackageDefinition(definition);
    const server: Server = grpcServer({});
    const result = await pipeGrpc(server, Application);
    const client = new pkg.hello.HelloService(
      `127.0.0.1:${result.port}`,
      channelCredentials.createInsecure()
    );
    try {
      const reply = await new Promise<any>((resolve, reject) => {
        client.SayHello({name: "ada"}, (error: any, value: any) =>
          error === null || error === undefined ? resolve(value) : reject(error));
      });
      expect(reply).toEqual({message: "traced ada"});
    } finally {
      client.close();
      await shutdownGrpc(server, {timeoutMs: 1000});
    }

    const span = fake.spans.find(item => item.name === "grpc hello.HelloService/SayHello");
    expect(span).toBeDefined();
    expect(span.options.kind).toBe("server");
    expect(span.attributes["rpc.system"]).toBe("grpc");
    expect(span.attributes["rpc.service"]).toBe("hello.HelloService");
    expect(span.attributes["rpc.method"]).toBe("SayHello");
    expect(span.attributes["typeix.grpc.controller"]).toBe("TracedGreeterController");
    expect(span.ended).toBe(true);
  });
});
