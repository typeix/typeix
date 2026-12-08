import {join} from "path";
import {Server, credentials, loadPackageDefinition, status} from "@grpc/grpc-js";
import {loadSync} from "@grpc/proto-loader";
import {RootModule} from "@typeix/resty";
import {GrpcController} from "../decorators/controller";
import {BidiStream, ClientStream, ServerStream, Unary} from "../decorators/methods";
import {GrpcDeadline, GrpcMessage} from "../decorators/params";
import {GrpcConfiguration} from "../decorators/configuration";
import {DEFAULT_LOADER_OPTIONS} from "../helpers/proto";
import {GrpcError} from "../helpers/status";
import {grpcServer, pipeGrpc, shutdownGrpc} from "./server";

const FIXTURES = join(__dirname, "..", "helpers", "fixtures");
const definition = loadSync([join(FIXTURES, "vault.proto")], DEFAULT_LOADER_OPTIONS);
const pkg: any = loadPackageDefinition(definition);

/** set by the handlers, so a test can see whether the signal fired */
const observed: {deadlineAborted?: boolean; stoppedEarly?: boolean} = {};

@GrpcController({service: "vault.VaultService"})
class VaultController {
  @Unary()
  async stats(): Promise<{files: string; bytes: string}> {
    return {files: "0", bytes: "0"};
  }

  @ClientStream()
  async upload(): Promise<{id: string; size: string}> {
    return {id: "x", size: "0"};
  }

  /**
   * One rpc serves three cases, driven by the request, so the proto stays as published:
   * `quick` answers at once, `slow` streams until the client goes away, `wait` waits for its
   * deadline.
   */
  @ServerStream()
  async *download(
    @GrpcMessage() request: {id: string},
    @GrpcDeadline() signal: AbortSignal
  ): AsyncIterable<{data: Buffer}> {
    if (request.id === "quick") {
      yield {data: Buffer.from("only")};
      return;
    }
    if (request.id === "wait") {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 3000);
        signal.addEventListener("abort", () => {
          observed.deadlineAborted = true;
          clearTimeout(timer);
          resolve();
        });
      });
      if (signal.aborted) {
        throw new GrpcError(status.DEADLINE_EXCEEDED, "took too long");
      }
      yield {data: Buffer.from("late")};
      return;
    }
    for (let index = 0; index < 100; index++) {
      if (signal.aborted) {
        observed.stoppedEarly = true;
        return;
      }
      yield {data: Buffer.from(`chunk-${index}`)};
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }

  @BidiStream()
  sync(): void {
    return undefined;
  }

  @ServerStream()
  async *failing(): AsyncIterable<{data: Buffer}> {
    yield {data: Buffer.from("one")};
  }
}

@GrpcConfiguration({protoPath: [join(FIXTURES, "vault.proto")]})
@RootModule({shared_providers: [], controllers: [VaultController]})
class Application {
}

/**
 * Poll until a condition holds.
 * @param predicate the condition
 * @param timeout maximum wait, milliseconds
 */
async function waitFor(predicate: () => boolean, timeout = 5000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeout) {
      throw new Error("timed out waiting for the condition");
    }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

describe("deadlines and cancellation", () => {
  let server: Server;
  let port: number;
  const clients: Array<any> = [];

  beforeAll(async () => {
    server = grpcServer({});
    const result = await pipeGrpc(server, Application);
    port = result.port;
  });

  afterAll(async () => {
    for (const client of clients) {
      client.close();
    }
    await shutdownGrpc(server, {timeoutMs: 500});
  });

  function vault(): any {
    const client = new pkg.vault.VaultService(`127.0.0.1:${port}`, credentials.createInsecure());
    clients.push(client);
    return client;
  }

  it("should abort the handler signal when the deadline passes", async () => {
    /**
     * `deadline` from the client becomes an aborted signal inside the handler. A server-streaming
     * call has no callback, so the status arrives as an `error` event.
     */
    const error = await new Promise<any>(resolve => {
      const call = vault().Download({id: "wait"}, {deadline: Date.now() + 300});
      call.on("data", () => undefined);
      call.on("error", (problem: any) => resolve(problem));
    });
    expect(error.code).toBe(status.DEADLINE_EXCEEDED);
    /**
     * The client's deadline and the server's timer fire at the same instant, so the flag may be set
     * a tick after the client returns. Waiting keeps the assertion about the server, not about which
     * timer won the race.
     */
    await waitFor(() => observed.deadlineAborted === true);
  });

  it("should stop writing when the client cancels a stream", async () => {
    const received: Array<string> = [];
    const outcome = await new Promise<{code?: number}>((resolve, reject) => {
      const call = vault().Download({id: "slow"});
      call.on("data", (item: any) => {
        received.push(item.data.toString("utf8"));
        if (received.length === 2) {
          call.cancel();
        }
      });
      call.on("error", (error: any) => resolve({code: error.code}));
      call.on("end", () => reject(new Error("the stream finished instead of being cancelled")));
    });
    expect(outcome.code).toBe(status.CANCELLED);
    /** it stopped early, rather than writing all hundred chunks */
    expect(received.length).toBeLessThan(10);
  });

  it("should answer normally under a generous deadline", async () => {
    const items = await new Promise<Array<string>>((resolve, reject) => {
      const received: Array<string> = [];
      const call = vault().Download({id: "quick"}, {deadline: Date.now() + 5000});
      call.on("data", (item: any) => received.push(item.data.toString("utf8")));
      call.on("end", () => resolve(received));
      call.on("error", reject);
    });
    expect(items).toEqual(["only"]);
  });
});
