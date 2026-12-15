import {createServer, Server} from "http";
import {WebSocket} from "ws";
import {Injector, Injectable} from "@typeix/di";
import {Inject, RootModule, pipeServer} from "@typeix/resty";
import {Args, Subscribe, WebSocketController, pipeWebSocket} from "@typeix/resty-ws";
import {closeServer, listen, settle, waitFor} from "../helpers/http";
import {barrier, Barrier} from "../helpers/synchronization";

let connectionInstances = 0;
let messageGate: Barrier | undefined;
const capturedInjectors: Array<Injector> = [];

@Injectable()
class ConnectionState {
  tenant = "";
}

@WebSocketController({
  socketOptions: {path: "/ws-isolation"},
  providers: [ConnectionState]
})
class IsolationSocketController {
  @Inject() socket: WebSocket;
  @Inject() state: ConnectionState;
  @Inject() injector!: Injector;
  readonly instanceId = ++connectionInstances;

  @Subscribe("message")
  async onEcho(@Args() args: Array<any>): Promise<object> {
    const message = JSON.parse(args[0].toString("utf8"));
    this.state.tenant = String(message.tenant);
    capturedInjectors.push(this.injector);
    if (messageGate !== undefined) {
      await messageGate.wait();
    }
    return {tenant: this.state.tenant, instanceId: this.instanceId};
  }
}

@RootModule({shared_providers: [], controllers: [IsolationSocketController]})
class SocketApplication {
}

interface BootedWs {
  server: Server;
  port: number;
  close(): Promise<void>;
}

async function bootWs(): Promise<BootedWs> {
  const server = createServer();
  await pipeServer(server, SocketApplication);
  await pipeWebSocket(server, SocketApplication);
  const port = await listen(server);
  return {server, port, close: () => closeServer(server)};
}

interface WsClient {
  socket: WebSocket;
  next(): Promise<any>;
  send(payload: any): void;
  close(): Promise<void>;
}

function connect(port: number, path = "/ws-isolation"): Promise<WsClient> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    const received: Array<any> = [];
    const waiters: Array<(value: any) => void> = [];
    socket.on("message", data => {
      const text = data.toString();
      let value: any = text;
      try {
        value = JSON.parse(text);
      } catch {
        value = text;
      }
      const waiter = waiters.shift();
      if (waiter !== undefined) {
        waiter(value);
      } else {
        received.push(value);
      }
    });
    socket.once("error", reject);
    socket.once("open", () => resolve({
      socket,
      send: payload => socket.send(JSON.stringify(payload)),
      next(): Promise<any> {
        if (received.length > 0) {
          return Promise.resolve(received.shift());
        }
        return new Promise((ok, fail) => {
          const timer = setTimeout(() => fail(new Error("timed out waiting for ws message")), 3000);
          waiters.push(value => {
            clearTimeout(timer);
            ok(value);
          });
        });
      },
      close: () => new Promise<void>(done => {
        socket.once("close", () => done());
        socket.close();
      })
    }));
  });
}

describe("WebSocket transport isolation", () => {

  beforeEach(() => {
    connectionInstances = 0;
    capturedInjectors.length = 0;
    messageGate = undefined;
  });

  it("should create one controller and connection state per connection", async () => {
    const booted = await bootWs();
    const clients = await Promise.all([connect(booted.port), connect(booted.port)]);
    try {
      clients[0].send({name: "echo", tenant: "first"});
      clients[1].send({name: "echo", tenant: "second"});
      const [first, second] = await Promise.all([clients[0].next(), clients[1].next()]);
      expect(first.tenant).toBe("first");
      expect(second.tenant).toBe("second");
      expect(first.instanceId).not.toBe(second.instanceId);
      expect(connectionInstances).toBe(2);
    } finally {
      await Promise.all(clients.map(client => client.close()));
      await booted.close();
    }
  });

  it("should isolate concurrent connections through the connection injector", async () => {
    const booted = await bootWs();
    const count = 20;
    const clients = await Promise.all(Array.from({length: count}, () => connect(booted.port)));
    messageGate = barrier(count);
    try {
      for (let index = 0; index < count; index += 1) {
        clients[index].send({name: "echo", tenant: `tenant-${index}`});
      }
      const responses = await Promise.all(clients.map(client => client.next()));
      for (let index = 0; index < count; index += 1) {
        expect(responses[index].tenant).toBe(`tenant-${index}`);
      }
      expect(new Set(responses.map(response => response.instanceId)).size).toBe(count);
    } finally {
      await Promise.all(clients.map(client => client.close()));
      await booted.close();
    }
  });

  it("should reuse the controller and state for multiple messages on one connection", async () => {
    const booted = await bootWs();
    const client = await connect(booted.port);
    try {
      client.send({name: "echo", tenant: "one"});
      const first = await client.next();
      client.send({name: "echo", tenant: "two"});
      const second = await client.next();
      expect(first.instanceId).toBe(second.instanceId);
      expect(first.tenant).toBe("one");
      expect(second.tenant).toBe("two");
    } finally {
      await client.close();
      await booted.close();
    }
  });

  it("should destroy the connection injector when the socket closes", async () => {
    const booted = await bootWs();
    const client = await connect(booted.port);
    client.send({name: "echo", tenant: "closing"});
    await client.next();
    expect(capturedInjectors.length).toBe(1);
    const injector = capturedInjectors[0];
    await client.close();
    await waitFor(() => injector.has(ConnectionState) === false);
    await settle(10);
    expect(injector.has(WebSocket)).toBe(false);
    await booted.close();
  });
});
