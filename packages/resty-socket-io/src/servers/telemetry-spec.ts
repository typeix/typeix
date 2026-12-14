import {IncomingMessage} from "http";
import {createServer} from "http";
import {AddressInfo} from "net";
import {Inject, Injectable, pipeServer, RootModule, TELEMETRY} from "@typeix/resty";
import {Args, Middleware, SocketIOController, Subscribe} from "../decorators";
import {Socket} from "socket.io";
import {Manager} from "socket.io-client";
import {pipeWebSocket} from "./server";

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

describe("socket.io telemetry", () => {

  it("should create connection, middleware and event spans", async () => {
    const fake = collector();
    const messages: Array<string> = [];

    @Injectable()
    class TraceMiddleware implements Middleware {
      @Inject() socket: Socket;
      @Inject() request: IncomingMessage;

      use(_socket: Socket, next: (err?: Error) => void): void {
        next();
      }
    }

    @SocketIOController({middlewares: [TraceMiddleware]})
    class ChatController {
      @Inject() socket: Socket;

      @Subscribe("message")
      onMessage(@Args() data: Array<any>): void {
        messages.push(String(data));
        this.socket.send(data);
      }
    }

    @RootModule({
      shared_providers: [{provide: TELEMETRY, useValue: fake.telemetry}],
      controllers: [ChatController]
    })
    class Application {
    }

    const server = createServer();
    await pipeServer(server, Application);
    await pipeWebSocket(server, Application);
    const port = await new Promise<number>(resolve => server.listen(0, () => {
      resolve((server.address() as AddressInfo).port);
    }));
    try {
      const manager = new Manager(`ws://localhost:${port}`, {reconnection: false});
      const client = manager.socket("/");
      await new Promise<void>((resolve, reject) => {
        client.on("connect", () => {
          client.send(JSON.stringify({name: "message"}));
          setTimeout(resolve, 80);
        });
        client.on("connect_error", reject);
      });
      client.disconnect();
      client.close();
      await new Promise(resolve => setTimeout(resolve, 40));
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }

    expect(messages.length).toBeGreaterThanOrEqual(1);
    const connection = fake.spans.find(span => span.name === "socket.io connection");
    const middleware = fake.spans.find(span => span.name === "socket.io.middleware TraceMiddleware");
    const event = fake.spans.find(span => span.name === "socket.io.event message");
    expect(connection).toBeDefined();
    expect(connection.attributes["network.protocol.name"]).toBe("socket.io");
    expect(connection.attributes["typeix.socket.controller"]).toBe("ChatController");
    expect(connection.ended).toBe(true);
    expect(middleware).toBeDefined();
    expect(middleware.attributes["typeix.middleware"]).toBe("TraceMiddleware");
    expect(middleware.attributes["typeix.middleware.kind"]).toBe("socket.io");
    expect(middleware.ended).toBe(true);
    expect(event).toBeDefined();
    expect(event.attributes["typeix.socket.event"]).toBe("message");
    expect(event.attributes["network.protocol.name"]).toBe("socket.io");
    expect(event.options.kind).toBe("internal");
    expect(event.ended).toBe(true);
  });
});
