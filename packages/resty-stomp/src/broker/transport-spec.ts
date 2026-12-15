import {createServer} from "http";
import {AddressInfo} from "net";
import {WebSocket} from "ws";
import {Inject, pipeServer, RootModule} from "@typeix/resty";
import {Destination, FrameBody, OnConnect, StompController} from "../decorators";
import {StompLink} from "../session";
import {pipeStomp} from "../servers/server";
import {FrameBuffer, StompFrame, writeFrame} from "../protocol";
import {FakeBroker} from "./fake-broker";
import {StompClient} from "./client";
import {BrokerRelay} from "./relay";

@StompController({path: "/stomp"})
class TransportController {
  @Inject() link: StompLink;

  @OnConnect()
  connect(): object {
    return {user: "transport"};
  }

  @Destination("/app/publish")
  publish(@FrameBody("utf8") body: string): void {
    const [destination, payload] = body.split("|");
    this.link.send(destination, payload);
  }
}

@RootModule({shared_providers: [], controllers: [TransportController]})
class Application {
}

class Client {
  private readonly received: Array<StompFrame> = [];
  private readonly waiters: Array<() => void> = [];
  private readonly buffer = new FrameBuffer();

  private constructor(readonly socket: WebSocket) {
    socket.on("message", (data: Buffer) => {
      for (const chunk of this.buffer.push(Buffer.isBuffer(data) ? data : Buffer.from(data))) {
        if (chunk.kind === "frame") {
          this.received.push(chunk.frame);
          this.waiters.splice(0).forEach(resolve => resolve());
        }
      }
    });
  }

  static connect(port: number): Promise<Client> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/stomp`);
      socket.once("open", () => resolve(new Client(socket)));
      socket.once("error", reject);
    });
  }

  send(command: string, headers: Record<string, string>, body = ""): void {
    this.socket.send(writeFrame({command: command as any, headers, body: Buffer.from(body, "utf8")}));
  }

  async connect(): Promise<StompFrame> {
    this.send("CONNECT", {"accept-version": "1.2", host: "x"});
    return await this.next();
  }

  async next(timeout = 4000): Promise<StompFrame> {
    if (this.received.length > 0) {
      return this.received.shift()!;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for a frame")), timeout);
      this.waiters.push(() => {
        clearTimeout(timer);
        resolve(this.received.shift()!);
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

async function instanceOf(relayUrl: string): Promise<{port: number; close: () => Promise<void>}> {
  const server = createServer();
  await pipeServer(server, Application);
  await pipeStomp(server, Application, {relay: {url: relayUrl, reconnectDelay: 0}});
  await new Promise<void>(resolve => server.listen(0, () => resolve()));
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  };
}

describe("relay over the WebSocket transport", () => {
  it("should connect, subscribe and deliver over ws://", async () => {
    /** the same broker, reached over ws:// instead of stomp:// */
    const broker = new FakeBroker({transport: "ws"});
    const port = await broker.start();
    const instance = await instanceOf(`ws://127.0.0.1:${port}/ws`);

    const subscriber = await Client.connect(instance.port);
    await subscriber.connect();
    subscriber.send("SUBSCRIBE", {id: "w", destination: "/topic/ws", receipt: "r"});
    await subscriber.next();

    const publisher = await Client.connect(instance.port);
    await publisher.connect();
    publisher.send("SEND", {destination: "/app/publish"}, "/topic/ws|over-websocket");

    const message = await subscriber.next();
    expect(message.body.toString()).toBe("over-websocket");
    expect(message.headers.subscription).toBe("w");

    await subscriber.close();
    await publisher.close();
    await instance.close();
    await broker.stop();
  });
});

describe("broker client edge cases", () => {
  it("should reject when nothing is listening", async () => {
    const client = new StompClient({url: "stomp://127.0.0.1:1", reconnectDelay: 0});
    await expect(client.connect()).rejects.toThrow();
    expect(client.state).toBe("connecting");
    client.close();
    expect(client.state).toBe("closed");
  });

  it("should refuse to send before it is connected", () => {
    const client = new StompClient({url: "stomp://127.0.0.1:1", reconnectDelay: 0});
    expect(() => client.send({command: "SEND", headers: {}, body: Buffer.alloc(0)})).toThrow(/cannot send/);
    client.close();
  });

  it("should close the relay and drop the session", async () => {
    const broker = new FakeBroker();
    const url = `stomp://127.0.0.1:${await broker.start()}`;
    const client = new StompClient({url, reconnectDelay: 0});
    const relay = new BrokerRelay(client, {url}, () => undefined);
    await relay.start();
    expect(relay.connected).toBe(true);
    relay.close();
    expect(relay.connected).toBe(false);
    await broker.stop();
  });

  it("should report a broker delivery nobody subscribed to", async () => {
    const broker = new FakeBroker();
    const errors: Array<Error> = [];
    const url = `stomp://127.0.0.1:${await broker.start()}`;
    const client = new StompClient({url, reconnectDelay: 0});
    const relay = new BrokerRelay(client, {url}, error => errors.push(error));
    await relay.start();
    /** no subscription exists, so the relay reports it instead of dropping silently */
    broker.deliver("/topic/orphan", "nobody", {}, "no-such-subscription");
    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const poll = (): void => {
        if (errors.some(error => /no subscription matches/.test(error.message))) {
          resolve();
          return;
        }
        if (Date.now() - started > 5000) {
          reject(new Error("timed out waiting for the relay to report an orphan delivery"));
          return;
        }
        setTimeout(poll, 10);
      };
      poll();
    });
    relay.close();
    await broker.stop();
  });
});
