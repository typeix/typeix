import {createServer} from "http";
import {AddressInfo} from "net";
import {WebSocket} from "ws";
import {Inject, pipeServer, RootModule} from "@typeix/resty";
import {Destination, FrameBody, OnConnect, StompController} from "../decorators";
import {StompLink} from "../session";
import {pipeStomp} from "../servers/server";
import {writeFrame, parseFrame, StompFrame} from "../protocol";
import {FakeBroker} from "./fake-broker";
import {parseBrokerUrl} from "./client";

@StompController({path: "/stomp"})
class RelayController {
  @Inject() link: StompLink;

  @OnConnect()
  connect(): object {
    return {user: "relay"};
  }

  @Destination("/app/chat.send")
  send(@FrameBody("utf8") text: string): void {
    this.link.send("/topic/chat", text);
  }
}

@RootModule({shared_providers: [], controllers: [RelayController]})
class Application {
}

/**
 * Wait until a condition holds, instead of sleeping for a guessed duration.
 *
 * Fixed `setTimeout` waits are the classic flake: 100 ms is plenty on an idle machine and not
 * enough when 16 packages run in parallel. Polling makes the suite deterministic.
 *
 * @param predicate condition to wait for
 * @param timeout maximum wait, in milliseconds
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

/**
 * A client of one application instance.
 */
class Client {
  private readonly received: Array<StompFrame> = [];
  private readonly waiters: Array<() => void> = [];
  private readonly buffer: import("../protocol/buffer").FrameBuffer;

  private constructor(readonly socket: WebSocket) {
    const {FrameBuffer} = require("../protocol/buffer");
    this.buffer = new FrameBuffer();
    socket.on("message", (data: Buffer) => {
      for (const chunk of this.buffer.push(data)) {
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

  send(frame: Partial<StompFrame> & {command: any; headers: Record<string, string>}): void {
    this.socket.send(writeFrame({
      command: frame.command,
      headers: frame.headers,
      body: frame.body ?? Buffer.alloc(0)
    }));
  }

  async connect(login = "ada"): Promise<StompFrame> {
    this.send({command: "CONNECT", headers: {"accept-version": "1.2", host: "x", login}});
    return await this.next();
  }

  async next(timeout = 3000): Promise<StompFrame> {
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

/**
 * A mount that never reconnects, so an outage stays an outage for the duration of the test.
 * @param brokerUrl broker endpoint
 */
async function instanceWithoutReconnect(brokerUrl: string): Promise<{port: number; close: () => Promise<void>}> {
  const server = createServer();
  await pipeServer(server, Application);
  await pipeStomp(server, Application, {relay: {url: brokerUrl, reconnectDelay: 0}});
  await new Promise<void>(resolve => server.listen(0, () => resolve()));
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  };
}

/**
 * One application instance sharing the fake broker.
 */
async function instanceOf(brokerUrl: string): Promise<{port: number; close: () => Promise<void>}> {
  const server = createServer();
  await pipeServer(server, Application);
  await pipeStomp(server, Application, {relay: {url: brokerUrl, reconnectDelay: 50}});
  await new Promise<void>(resolve => server.listen(0, () => resolve()));
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  };
}

describe("broker url parsing", () => {

  it("should read a STOMP over TCP url", () => {
    expect(parseBrokerUrl("stomp://localhost:61613")).toEqual({
      transport: "net", secure: false, host: "localhost", port: 61613, path: "/ws"
    });
  });

  it("should default the port to 61613", () => {
    expect(parseBrokerUrl("stomp://broker").port).toBe(61613);
  });

  it("should read a TLS url", () => {
    expect(parseBrokerUrl("stomps://broker:61614")).toMatchObject({transport: "net", secure: true});
  });

  it("should read a WebSocket url and keep the path", () => {
    expect(parseBrokerUrl("ws://broker:15674/ws")).toMatchObject({transport: "ws", secure: false, path: "/ws"});
    expect(parseBrokerUrl("wss://broker/ws")).toMatchObject({transport: "ws", secure: true, port: 443});
  });

  it("should refuse anything else", () => {
    expect(() => parseBrokerUrl("tcp://broker:61613")).toThrow(/not supported/);
    expect(() => parseBrokerUrl("broker:61613")).toThrow(/not supported/);
  });
});

describe("broker relay", () => {
  let broker: FakeBroker;
  let brokerUrl: string;
  let first: {port: number; close: () => Promise<void>};
  let second: {port: number; close: () => Promise<void>};

  beforeAll(async () => {
    broker = new FakeBroker();
    brokerUrl = `stomp://127.0.0.1:${await broker.start()}`;
    first = await instanceOf(brokerUrl);
    second = await instanceOf(brokerUrl);
  });

  afterAll(async () => {
    await first.close();
    await second.close();
    await broker.stop();
  });

  it("should connect each instance to the broker", () => {
    const connects = broker.received.filter(frame => frame.command === "CONNECT");
    expect(connects.length).toBeGreaterThanOrEqual(2);
    expect(connects[0].headers["accept-version"]).toContain("1.2");
  });

  it("should forward a subscription upstream under a namespaced id", async () => {
    const client = await Client.connect(second.port);
    await client.connect();
    client.send({command: "SUBSCRIBE", headers: {id: "sub-1", destination: "/topic/chat"}});
    await waitFor(() => broker.subscriptionIds.some(id => id.endsWith(":sub-1")));
    await client.close();
  });

  it("should deliver a message published on another instance", async () => {
    /** the whole point: two processes, one broker */
    const subscriber = await Client.connect(second.port);
    await subscriber.connect();
    subscriber.send({command: "SUBSCRIBE", headers: {id: "cross", destination: "/topic/chat", receipt: "sub"}});
    await subscriber.next();
    await waitFor(() => broker.subscriptionIds.some(id => id.endsWith(":cross")));

    const publisher = await Client.connect(first.port);
    await publisher.connect();
    publisher.send({
      command: "SEND",
      headers: {destination: "/app/chat.send"},
      body: Buffer.from("cross-instance", "utf8")
    });

    const message = await subscriber.next();
    expect(message.command).toBe("MESSAGE");
    expect(message.headers.destination).toBe("/topic/chat");
    expect(message.body.toString()).toBe("cross-instance");
    await subscriber.close();
    await publisher.close();
  });

  it("should translate the subscription id back for the client", async () => {
    const client = await Client.connect(second.port);
    await client.connect();
    client.send({command: "SUBSCRIBE", headers: {id: "renamed", destination: "/topic/chat", receipt: "sub"}});
    await client.next();
    await waitFor(() => broker.subscriptionIds.some(id => id.endsWith(":renamed")));
    broker.deliver("/topic/chat", "direct");
    const message = await client.next();
    expect(message.headers.subscription).toBe("renamed");
    await client.close();
  });

  it("should forward a receipt and answer it when the broker confirms", async () => {
    const client = await Client.connect(first.port);
    await client.connect();
    const sent = broker.received.length;
    client.send({
      command: "SEND",
      headers: {destination: "/app/nowhere", receipt: "client-receipt"},
      body: Buffer.from("payload", "utf8")
    });
    const receipt = await client.next();
    expect(receipt.command).toBe("RECEIPT");
    /** the client sees its own id, not the one the relay invented */
    expect(receipt.headers["receipt-id"]).toBe("client-receipt");
    const forwarded = broker.received.slice(sent).filter(frame => frame.command === "SEND");
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0].headers.receipt).toMatch(/^receipt-/);
    await client.close();
  });

  it("should forward a SEND no controller handles", async () => {
    const client = await Client.connect(first.port);
    await client.connect();
    client.send({
      command: "SEND",
      headers: {destination: "/topic/elsewhere"},
      body: Buffer.from("forwarded", "utf8")
    });
    await waitFor(() => broker.received.some(frame =>
      frame.command === "SEND" && frame.headers.destination === "/topic/elsewhere"
    ));
    const forwarded = broker.received.filter(frame =>
      frame.command === "SEND" && frame.headers.destination === "/topic/elsewhere"
    );
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0].body.toString()).toBe("forwarded");
    await client.close();
  });

  it("should forward ACK and NACK to the broker", async () => {
    const client = await Client.connect(second.port);
    await client.connect();
    client.send({
      command: "SUBSCRIBE",
      headers: {id: "acked", destination: "/topic/chat", ack: "client-individual", receipt: "sub"}
    });
    await client.next();
    await waitFor(() => broker.subscriptionIds.some(id => id.endsWith(":acked")));
    broker.deliver("/topic/chat", "needs-ack");
    const message = await client.next();
    client.send({command: "ACK", headers: {id: message.headers["message-id"], subscription: "acked"}});
    client.send({command: "NACK", headers: {id: message.headers["message-id"], subscription: "acked"}});
    await waitFor(() => broker.acks.length > 0 && broker.nacks.length > 0);
    const lastAck = broker.acks[broker.acks.length - 1];
    const lastNack = broker.nacks[broker.nacks.length - 1];
    expect(lastAck.headers.id).toBe(message.headers["message-id"]);
    expect(lastNack.headers.id).toBe(message.headers["message-id"]);
    /** the upstream subscription id, not the client one */
    expect(lastAck.headers.subscription).toMatch(/:acked$/);
    await client.close();
  });

  it("should unsubscribe upstream when the client does", async () => {
    const client = await Client.connect(first.port);
    await client.connect();
    client.send({command: "SUBSCRIBE", headers: {id: "gone", destination: "/topic/chat", receipt: "sub"}});
    await client.next();
    await waitFor(() => broker.subscriptionIds.some(id => id.endsWith(":gone")));
    client.send({command: "UNSUBSCRIBE", headers: {id: "gone"}});
    await waitFor(() => !broker.subscriptionIds.some(id => id.endsWith(":gone")));
    await client.close();
  });

  it("should drop subscriptions when the client disconnects", async () => {
    const client = await Client.connect(first.port);
    await client.connect();
    client.send({command: "SUBSCRIBE", headers: {id: "orphan", destination: "/topic/chat", receipt: "sub"}});
    await client.next();
    await waitFor(() => broker.subscriptionIds.some(id => id.endsWith(":orphan")));
    await client.close();
    await waitFor(() => !broker.subscriptionIds.some(id => id.endsWith(":orphan")));
  });

  it("should send connectHeaders over the computed ones", async () => {
    const broker = new FakeBroker();
    const url = `stomp://127.0.0.1:${await broker.start()}`;
    const server = createServer();
    await pipeServer(server, Application);
    await pipeStomp(server, Application, {
      relay: {url, login: "svc", passcode: "secret", connectHeaders: {host: "/custom", "x-probe": "1"}}
    });
    const connect = broker.received.find(frame => frame.command === "CONNECT") as StompFrame;
    expect(connect.headers.host).toBe("/custom");
    expect(connect.headers["x-probe"]).toBe("1");
    expect(connect.headers.login).toBe("svc");
    await new Promise<void>(resolve => server.close(() => resolve()));
    await broker.stop();
  });

  it("should refuse a forwarded SEND while the broker session is down", async () => {
    const broker = new FakeBroker();
    /** the broker stops and the relay never reconnects, so the session stays down */
    const instance = await instanceWithoutReconnect(`stomp://127.0.0.1:${await broker.start()}`);
    const client = await Client.connect(instance.port);
    await client.connect();
    await broker.stop();
    await new Promise(resolve => setTimeout(resolve, 200));

    client.send({
      command: "SEND",
      headers: {destination: "/topic/orphaned"},
      body: Buffer.from("lost", "utf8")
    });
    const error = await client.next();
    expect(error.command).toBe("ERROR");
    expect(error.headers.message).toMatch(/no handler for destination/);
    await client.close();
    await instance.close();
  });

  it("should fail a handler publish while the broker session is down", async () => {
    const broker = new FakeBroker();
    const instance = await instanceWithoutReconnect(`stomp://127.0.0.1:${await broker.start()}`);
    const client = await Client.connect(instance.port);
    await client.connect();
    await broker.stop();
    await new Promise(resolve => setTimeout(resolve, 200));

    /** the handler calls link.send, the relay cannot reach the broker, the client learns about it */
    client.send({
      command: "SEND",
      headers: {destination: "/app/chat.send"},
      body: Buffer.from("cannot publish", "utf8")
    });
    const error = await client.next();
    expect(error.command).toBe("ERROR");
    expect(error.headers.message).toMatch(/broker is disconnected, cannot send SEND/);
    await client.close();
    await instance.close();
  });

  it("should refuse a connection when the broker refuses", async () => {
    const refusing = new FakeBroker({refuseConnect: true});
    const url = `stomp://127.0.0.1:${await refusing.start()}`;
    const server = createServer();
    await pipeServer(server, Application);
    await expect(pipeStomp(server, Application, {relay: {url, reconnectDelay: 0}}))
      .rejects.toThrow(/rejected the session|access refused/);
    await refusing.stop();
  });
});

describe("broker relay reconnection", () => {
  it("should re-subscribe after the broker drops the session", async () => {
    const broker = new FakeBroker();
    const instance = await instanceOf(`stomp://127.0.0.1:${await broker.start()}`);
    const client = await Client.connect(instance.port);
    await client.connect();
    client.send({command: "SUBSCRIBE", headers: {id: "resub", destination: "/topic/chat", receipt: "sub"}});
    await client.next();
    await waitFor(() => broker.subscriptionIds.filter(id => id.endsWith(":resub")).length === 1);

    broker.disconnect();
    /** the old registration must be gone before the new one can be observed */
    await waitFor(() => broker.subscriptionIds.filter(id => id.endsWith(":resub")).length === 0, 10000);
    /** the relay reconnected and registered the subscription again, without the client noticing */
    await waitFor(() => broker.subscriptionIds.filter(id => id.endsWith(":resub")).length >= 1, 10000);
    broker.deliver("/topic/chat", "after-reconnect");
    const message = await client.next();
    expect(message.body.toString()).toBe("after-reconnect");

    await client.close();
    await instance.close();
    await broker.stop();
  });
});

export {parseFrame};
