import {createServer} from "http";
import {AddressInfo} from "net";
import {WebSocket} from "ws";
import {Inject, Logger, pipeServer, RootModule, TELEMETRY} from "@typeix/resty";
import {Destination, FrameBody, OnConnect, StompController, StompLink} from "../index";
import {pipeStomp} from "./server";
import {FrameBuffer} from "../protocol";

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
          ended: false,
          context(): {value: {spanId: string}} {
            return {value: {spanId: `span-${id}`}};
          },
          setAttribute(key: string, value: any): void {
            span.attributes[key] = value;
          },
          recordException(): void {
            /** noop */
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

class MiniClient {
  private readonly buffer = new FrameBuffer();
  private readonly received: Array<any> = [];
  private readonly waiters: Array<() => void> = [];

  private constructor(readonly socket: WebSocket) {
    socket.on("message", (data: Buffer) => {
      for (const chunk of this.buffer.push(data)) {
        if (chunk.kind === "frame") {
          this.received.push(chunk.frame);
          this.waiters.splice(0).forEach(resolve => resolve());
        }
      }
    });
  }

  static connect(port: number, path = "/stomp"): Promise<MiniClient> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
      socket.once("open", () => resolve(new MiniClient(socket)));
      socket.once("error", reject);
    });
  }

  sendFrame(command: string, headers: Record<string, string>, body = ""): void {
    const {writeFrame} = require("../protocol");
    this.socket.send(writeFrame({
      command,
      headers,
      rawHeaders: Object.entries(headers),
      body: Buffer.from(body, "utf8")
    }));
  }

  async next(timeout = 2000): Promise<any> {
    if (this.received.length > 0) {
      return this.received.shift();
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for a frame")), timeout);
      this.waiters.push(() => {
        clearTimeout(timer);
        resolve(this.received.shift());
      });
    });
  }

  close(): Promise<void> {
    return new Promise(resolve => {
      this.socket.once("close", () => resolve());
      this.socket.close();
    });
  }
}

describe("stomp telemetry", () => {

  it("should create connection and frame spans", async () => {
    const fake = collector();

    @StompController({path: "/stomp-telemetry"})
    class TracedStompController {
      @Inject() link: StompLink;
      @Inject() logger: Logger;

      @OnConnect()
      connect(): object {
        return {user: "traced"};
      }

      @Destination("/app/traced")
      handle(@FrameBody("utf8") text: string): void {
        this.link.send("/topic/traced", {text});
      }
    }

    @RootModule({
      shared_providers: [{provide: TELEMETRY, useValue: fake.telemetry}],
      controllers: [TracedStompController]
    })
    class Application {
    }

    const server = createServer();
    await pipeServer(server, Application);
    await pipeStomp(server, Application, {heartbeat: [0, 0]});
    const port = await new Promise<number>(resolve => server.listen(0, () => {
      resolve((server.address() as AddressInfo).port);
    }));
    try {
      const client = await MiniClient.connect(port, "/stomp-telemetry");
      client.sendFrame("CONNECT", {"accept-version": "1.2", host: "localhost"});
      await client.next();
      client.sendFrame("SEND", {destination: "/app/traced", "content-type": "text/plain"}, "ping");
      await new Promise(resolve => setTimeout(resolve, 80));
      await client.close();
      await new Promise(resolve => setTimeout(resolve, 40));
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }

    const connection = fake.spans.find(span => span.name === "stomp connection");
    const connect = fake.spans.find(span => span.name === "stomp CONNECT");
    const send = fake.spans.find(span => span.name === "stomp SEND /app/traced");
    expect(connection).toBeDefined();
    expect(connection.attributes["network.protocol.name"]).toBe("stomp");
    expect(connection.attributes["typeix.stomp.controller"]).toBe("TracedStompController");
    expect(connection.ended).toBe(true);
    expect(connect).toBeDefined();
    expect(connect.attributes["stomp.command"]).toBe("CONNECT");
    expect(connect.attributes["typeix.stomp.handler"]).toBe("connect");
    expect(send).toBeDefined();
    expect(send.attributes["messaging.system"]).toBe("stomp");
    expect(send.attributes["messaging.destination.name"]).toBe("/app/traced");
    expect(send.attributes["typeix.stomp.handler"]).toBe("handle");
    expect(send.ended).toBe(true);
  });
});
