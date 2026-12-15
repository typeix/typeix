import {createServer} from "http";
import {AddressInfo} from "net";
import {WebSocket} from "ws";
import {Inject, pipeServer, RootModule} from "@typeix/resty";
import {Destination, FrameBody, OnConnect, StompController} from "../decorators";
import {StompLink} from "../session";
import {pipeStomp} from "../servers/server";
import {FrameBuffer, StompFrame, writeFrame} from "../protocol";

/**
 * The broker endpoint, e.g. `stomp://localhost:61613`. The suite is skipped unless it is set, so CI
 * stays hermetic; run it with
 *
 * ```bash
 * STOMP_BROKER_URL=stomp://127.0.0.1:61613 npm test
 * ```
 *
 * Verified against RabbitMQ 3.13 with `rabbitmq_stomp`; Artemis exposes the same endpoint on 61613.
 */
const BROKER_URL = process.env.STOMP_BROKER_URL;
const LOGIN = process.env.STOMP_BROKER_LOGIN ?? "svc";
const PASSCODE = process.env.STOMP_BROKER_PASSCODE ?? "secret";
const describeBroker = BROKER_URL === undefined ? describe.skip : describe;

@StompController({path: "/stomp"})
class BrokerController {
  @Inject() link: StompLink;

  @OnConnect()
  connect(): object {
    return {user: "broker"};
  }

  @Destination("/app/broker.publish")
  publish(@FrameBody("utf8") body: string): void {
    /** the framed body is "destination|payload" so one handler can publish anywhere */
    const [destination, payload] = body.split("|");
    this.link.send(destination, payload);
  }
}

@RootModule({shared_providers: [], controllers: [BrokerController]})
class Application {
}

class Client {
  private readonly received: Array<StompFrame> = [];
  private readonly waiters: Array<() => void> = [];
  private readonly buffer = new FrameBuffer();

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

  static connect(port: number): Promise<Client> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/stomp`);
      socket.once("open", () => resolve(new Client(socket)));
      socket.once("error", reject);
    });
  }

  send(command: string, headers: Record<string, string>, body = ""): void {
    this.socket.send(writeFrame({
      command: command as any,
      headers,
      body: Buffer.from(body, "utf8")
    }));
  }

  async connect(): Promise<StompFrame> {
    this.send("CONNECT", {"accept-version": "1.2", host: "x"});
    return await this.next();
  }

  async next(timeout = 5000): Promise<StompFrame> {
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

describeBroker("relay against a real broker", () => {
  let instances: Array<{port: number; close: () => Promise<void>}> = [];
  const configure = (): {url: string; login: string; passcode: string} => ({
    url: BROKER_URL as string,
    login: LOGIN,
    passcode: PASSCODE
  });

  /**
   * Mount one instance, retrying while the broker warms up.
   *
   * A container can map the port before `rabbitmq_stomp` is ready: the TCP connect succeeds and the
   * broker then closes the session. Retrying here keeps the suite honest instead of failing on a
   * broker that is still starting.
   *
   * @param attempts how many times to try
   */
  async function instanceOf(attempts = 15): Promise<{port: number; close: () => Promise<void>}> {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const server = createServer();
      await pipeServer(server, Application);
      try {
        await pipeStomp(server, Application, {relay: {...configure(), reconnectDelay: 0}});
      } catch (error) {
        await new Promise<void>(resolve => server.close(() => resolve()));
        if (attempt === attempts) {
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, 500));
        continue;
      }
      await new Promise<void>(resolve => server.listen(0, () => resolve()));
      return {
        port: (server.address() as AddressInfo).port,
        close: async () => {
          await new Promise<void>(resolve => server.close(() => resolve()));
        }
      };
    }
    throw new Error("the broker never accepted a session");
  }

  beforeAll(async () => {
    instances = [await instanceOf(), await instanceOf()];
  });

  afterAll(async () => {
    for (const instance of instances) {
      await instance.close();
    }
  });

  it("should connect the relay to the broker", async () => {
    const client = await Client.connect(instances[0].port);
    const connected = await client.connect();
    expect(connected.command).toBe("CONNECTED");
    await client.close();
  });

  it("should deliver a queue message published on the other instance", async () => {
    /** a RabbitMQ queue, named per run so a leftover queue cannot make the test pass by accident */
    const queue = `/queue/typeix.test.${Date.now()}`;
    const subscriber = await Client.connect(instances[1].port);
    await subscriber.connect();
    subscriber.send("SUBSCRIBE", {id: "q", destination: queue, ack: "client-individual", receipt: "s1"});
    await subscriber.next();

    const publisher = await Client.connect(instances[0].port);
    await publisher.connect();
    publisher.send("SEND", {destination: "/app/broker.publish"}, `${queue}|queued-over-the-broker`);

    const message = await subscriber.next();
    expect(message.command).toBe("MESSAGE");
    expect(message.headers.destination).toBe(queue);
    expect(message.body.toString()).toBe("queued-over-the-broker");
    /** acknowledged at the broker, which is what makes the queue usable */
    subscriber.send("ACK", {id: message.headers["message-id"], subscription: "q"});
    await subscriber.close();
    await publisher.close();
  });

  it("should deliver a topic message published on the other instance", async () => {
    const topic = `/topic/typeix.test.${Date.now()}`;
    const subscriber = await Client.connect(instances[1].port);
    await subscriber.connect();
    subscriber.send("SUBSCRIBE", {id: "t", destination: topic, receipt: "s2"});
    await subscriber.next();

    const publisher = await Client.connect(instances[0].port);
    await publisher.connect();
    publisher.send("SEND", {destination: "/app/broker.publish"}, `${topic}|topic-over-the-broker`);

    const message = await subscriber.next();
    expect(message.headers.destination).toBe(topic);
    expect(message.body.toString()).toBe("topic-over-the-broker");
    await subscriber.close();
    await publisher.close();
  });

  it("should answer a forwarded receipt from the broker", async () => {
    const client = await Client.connect(instances[0].port);
    await client.connect();
    client.send("SEND", {
      destination: `/queue/typeix.test.${Date.now()}`,
      receipt: "broker-receipt"
    }, "with-receipt");
    const receipt = await client.next();
    expect(receipt.command).toBe("RECEIPT");
    expect(receipt.headers["receipt-id"]).toBe("broker-receipt");
    await client.close();
  });
});
