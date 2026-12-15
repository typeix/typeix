import {Controller, pipeServer, RootModule, TELEMETRY} from "@typeix/resty";
import {createServer} from "http";
import {AddressInfo, WebSocket} from "ws";
import {Args, Subscribe, WebSocketController} from "../decorators";
import {pipeWebSocket} from "./server";

interface FakeSpan {
  name: string;
  options: any;
  attributes: Record<string, any>;
  status: any;
  ended: boolean;
  context(): {value: {spanId: string}};
  setAttribute(key: string, value: any): void;
  recordException(error: unknown): void;
  setStatus(status: any): void;
  end(): void;
}

function collector(): {spans: Array<FakeSpan>; telemetry: any} {
  const spans: Array<FakeSpan> = [];
  let counter = 0;
  return {
    spans,
    telemetry: {
      startSpan(name: string, options: any): FakeSpan {
        const span: FakeSpan = {
          name,
          options,
          attributes: {...(options?.attributes ?? {})},
          status: undefined,
          ended: false,
          context(): {value: {spanId: string}} {
            return {value: {spanId: `span-${counter}`}};
          },
          setAttribute(key: string, value: any): void {
            span.attributes[key] = value;
          },
          recordException(): void {
            /** not used here */
          },
          setStatus(status: any): void {
            span.status = status;
          },
          end(): void {
            span.ended = true;
          }
        };
        counter++;
        spans.push(span);
        return span;
      }
    }
  };
}

describe("ws telemetry", () => {

  it("should create connection and event spans with parent linkage", async () => {
    const fake = collector();

    @WebSocketController({socketOptions: {path: "/traced"}})
    class TracedController {
      @Subscribe("message")
      onMessage(@Args() [data]: [Buffer, boolean]): void {
        void data;
      }
    }

    @Controller({path: "/unused"})
    class UnusedController {
    }

    @RootModule({
      shared_providers: [{provide: TELEMETRY, useValue: fake.telemetry}],
      controllers: [TracedController, UnusedController]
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
      await new Promise<void>((resolve, reject) => {
        const client = new WebSocket(`ws://localhost:${port}/traced`);
        client.on("open", () => client.send(JSON.stringify({ping: true})));
        client.on("error", reject);
        setTimeout(() => {
          client.close();
          resolve();
        }, 80);
      });
      await new Promise(resolve => setTimeout(resolve, 30));
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }

    const connection = fake.spans.find(span => span.name === "ws connection");
    const event = fake.spans.find(span => span.name === "ws.event message");
    expect(connection).toBeDefined();
    expect(connection!.attributes["network.protocol.name"]).toBe("ws");
    expect(connection!.attributes["typeix.socket.controller"]).toBe("TracedController");
    expect(connection!.ended).toBe(true);
    expect(event).toBeDefined();
    expect(event!.options.kind).toBe("internal");
    expect(event!.options.parent).toBeDefined();
    expect(event!.options.parent.value.spanId).toMatch(/^span-\d+$/);
    expect(event!.attributes["typeix.socket.event"]).toBe("message");
    expect(event!.attributes["network.protocol.name"]).toBe("ws");
    expect(event!.ended).toBe(true);
  });
});
