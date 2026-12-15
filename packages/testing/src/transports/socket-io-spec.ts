import {createServer, Server} from "http";
import {Manager, Socket as ClientSocket} from "socket.io-client";
import {Injector, Injectable} from "@typeix/di";
import {Inject, RootModule, pipeServer} from "@typeix/resty";
import {
  Args,
  Socket,
  SocketIOController,
  Subscribe,
  pipeWebSocket
} from "@typeix/resty-socket-io";
import {closeServer, listen, settle, waitFor} from "../helpers/http";
import {barrier, Barrier} from "../helpers/synchronization";

let connectionInstances = 0;
let messageGate: Barrier | undefined;
const capturedInjectors: Array<Injector> = [];

@Injectable()
class ConnectionState {
  tenant = "";
}

@SocketIOController({providers: [ConnectionState]})
class IsolationSocketController {
  @Inject() socket: Socket;
  @Inject() state: ConnectionState;
  @Inject() injector!: Injector;
  readonly instanceId = ++connectionInstances;

  @Subscribe("message")
  async onMessage(@Args() args: Array<any>): Promise<object> {
    const message = JSON.parse(String(args[0]));
    this.state.tenant = String(message.tenant);
    capturedInjectors.push(this.injector);
    if (messageGate !== undefined) {
      await messageGate.wait();
    }
    return {tenant: this.state.tenant, instanceId: this.instanceId};
  }
}

@RootModule({shared_providers: [], controllers: [IsolationSocketController]})
class SocketIOApplication {
}

interface BootedSocketIO {
  server: Server;
  port: number;
  close(): Promise<void>;
}

async function bootSocketIO(): Promise<BootedSocketIO> {
  const server = createServer();
  await pipeServer(server, SocketIOApplication);
  await pipeWebSocket(server, SocketIOApplication);
  const port = await listen(server);
  return {server, port, close: () => closeServer(server)};
}

interface Client {
  socket: ClientSocket;
  send(payload: any): void;
  next(): Promise<any>;
  close(): Promise<void>;
}

function connect(port: number): Promise<Client> {
  return new Promise((resolve, reject) => {
    const manager = new Manager(`http://127.0.0.1:${port}`, {transports: ["websocket"]});
    const socket = manager.socket("/");
    const received: Array<any> = [];
    const waiters: Array<(value: any) => void> = [];
    socket.on("message", data => {
      let value: any = data;
      if (typeof data === "string") {
        try {
          value = JSON.parse(data);
        } catch {
          value = data;
        }
      }
      const waiter = waiters.shift();
      if (waiter !== undefined) {
        waiter(value);
      } else {
        received.push(value);
      }
    });
    socket.once("connect_error", reject);
    socket.once("connect", () => resolve({
      socket,
      send: payload => socket.send(JSON.stringify(payload)),
      next(): Promise<any> {
        if (received.length > 0) {
          return Promise.resolve(received.shift());
        }
        return new Promise((ok, fail) => {
          const timer = setTimeout(() => fail(new Error("timed out waiting for socket.io message")), 3000);
          waiters.push(value => {
            clearTimeout(timer);
            ok(value);
          });
        });
      },
      close: () => new Promise<void>(done => {
        socket.once("disconnect", () => {
          manager.removeAllListeners();
          done();
        });
        socket.disconnect();
      })
    }));
  });
}

describe("Socket.IO transport isolation", () => {

  beforeEach(() => {
    connectionInstances = 0;
    capturedInjectors.length = 0;
    messageGate = undefined;
  });

  it("should create one controller and connection state per connection", async () => {
    const booted = await bootSocketIO();
    const clients = await Promise.all([connect(booted.port), connect(booted.port)]);
    try {
      clients[0].send({tenant: "first"});
      clients[1].send({tenant: "second"});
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

  it("should isolate 20 concurrent connections", async () => {
    const booted = await bootSocketIO();
    const count = 20;
    const clients = await Promise.all(Array.from({length: count}, () => connect(booted.port)));
    messageGate = barrier(count);
    try {
      for (let index = 0; index < count; index += 1) {
        clients[index].send({tenant: `tenant-${index}`});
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

  it("should reuse the controller for multiple messages on one connection", async () => {
    const booted = await bootSocketIO();
    const client = await connect(booted.port);
    try {
      client.send({tenant: "one"});
      const first = await client.next();
      client.send({tenant: "two"});
      const second = await client.next();
      expect(first.instanceId).toBe(second.instanceId);
      expect(first.tenant).toBe("one");
      expect(second.tenant).toBe("two");
    } finally {
      await client.close();
      await booted.close();
    }
  });

  it("should destroy the connection injector on disconnect", async () => {
    const booted = await bootSocketIO();
    const client = await connect(booted.port);
    client.send({tenant: "closing"});
    await client.next();
    expect(capturedInjectors.length).toBe(1);
    const injector = capturedInjectors[0];
    await client.close();
    await waitFor(() => injector.has(ConnectionState) === false);
    await settle(10);
    expect(injector.has(Socket)).toBe(false);
    await booted.close();
  });
});
