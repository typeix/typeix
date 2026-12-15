import {createServer, Server} from "http";
import {WebSocket} from "ws";
import {Injectable} from "@typeix/di";
import {Inject, RootModule, pipeServer} from "@typeix/resty";
import {
  Destination,
  Frame,
  FrameBody,
  FrameHeaders,
  FrameBuffer,
  OnConnect,
  StompController,
  StompLink,
  writeFrame,
  pipeStomp
} from "@typeix/resty-stomp";
import {closeServer, listen, settle} from "../helpers/http";
import {barrier, Barrier} from "../helpers/synchronization";

let connectionInstances = 0;
let stompGate: Barrier | undefined;

@Injectable()
class ConnectionState {
  tenant = "";
  last = "";
}

@StompController({path: "/stomp-isolation", providers: [ConnectionState]})
class IsolationStompController {
  @Inject() link: StompLink;
  @Inject() state: ConnectionState;
  readonly instanceId = ++connectionInstances;

  @OnConnect()
  connect(@FrameHeaders() headers: Record<string, string>): object {
    this.state.tenant = String(headers.login ?? "");
    return {user: this.state.tenant};
  }

  @Destination("/app/iso")
  async handle(
    @Frame() frame: any,
    @FrameBody("utf8") text: string
  ): Promise<void> {
    this.state.last = text;
    if (stompGate !== undefined) {
      await stompGate.wait();
    }
    this.link.reply(frame, JSON.stringify({
      tenant: this.state.tenant,
      text: this.state.last,
      instanceId: this.instanceId
    }));
  }
}

@RootModule({shared_providers: [], controllers: [IsolationStompController]})
class StompApplication {
}

interface BootedStomp {
  server: Server;
  port: number;
  close(): Promise<void>;
}

async function bootStomp(): Promise<BootedStomp> {
  const server = createServer();
  await pipeServer(server, StompApplication);
  await pipeStomp(server, StompApplication, {heartbeat: [0, 0]});
  const port = await listen(server);
  return {server, port, close: () => closeServer(server)};
}

class StompClient {
  private readonly buffer = new FrameBuffer();
  private readonly received: Array<any> = [];
  private readonly waiters: Array<(value: any) => void> = [];

  private constructor(private readonly socket: WebSocket) {
    socket.on("message", (data: Buffer) => {
      for (const chunk of this.buffer.push(data)) {
        if (chunk.kind === "frame") {
          const waiter = this.waiters.shift();
          if (waiter !== undefined) {
            waiter(chunk.frame);
          } else {
            this.received.push(chunk.frame);
          }
        }
      }
    });
  }

  static connect(port: number, path = "/stomp-isolation"): Promise<StompClient> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
      socket.once("open", () => resolve(new StompClient(socket)));
      socket.once("error", reject);
    });
  }

  sendFrame(command: string, headers: Record<string, string>, body = ""): void {
    this.socket.send(writeFrame({
      command: command as any,
      headers,
      rawHeaders: Object.entries(headers),
      body: Buffer.from(body, "utf8")
    }));
  }

  next(timeoutMs = 3000): Promise<any> {
    if (this.received.length > 0) {
      return Promise.resolve(this.received.shift());
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for stomp frame")), timeoutMs);
      this.waiters.push(frame => {
        clearTimeout(timer);
        resolve(frame);
      });
    });
  }

  async connectOk(login: string): Promise<any> {
    this.sendFrame("CONNECT", {"accept-version": "1.2", host: "localhost", login});
    return await this.next();
  }

  close(): Promise<void> {
    return new Promise(resolve => {
      this.socket.once("close", () => resolve());
      this.socket.close();
    });
  }
}

describe("STOMP transport isolation", () => {

  beforeEach(() => {
    connectionInstances = 0;
    stompGate = undefined;
  });

  it("should isolate concurrent connections and their frame state", async () => {
    const booted = await bootStomp();
    const count = 20;
    const clients = await Promise.all(Array.from({length: count}, () => StompClient.connect(booted.port)));
    stompGate = barrier(count);
    try {
      for (let index = 0; index < count; index += 1) {
        const connected = await clients[index].connectOk(`tenant-${index}`);
        expect(connected.command).toBe("CONNECTED");
        clients[index].sendFrame("SUBSCRIBE", {id: `s-${index}`, destination: `/topic/reply-${index}`, receipt: `sub-${index}`});
        await clients[index].next();
      }
      for (let index = 0; index < count; index += 1) {
        clients[index].sendFrame(
          "SEND",
          {destination: "/app/iso", "reply-to": `/topic/reply-${index}`},
          `text-${index}`
        );
      }
      const messages = await Promise.all(clients.map(client => client.next()));
      const instanceIds = new Set<number>();
      for (let index = 0; index < count; index += 1) {
        const parsed = JSON.parse(messages[index].body.toString("utf8"));
        expect(parsed.tenant).toBe(`tenant-${index}`);
        expect(parsed.text).toBe(`text-${index}`);
        instanceIds.add(parsed.instanceId);
      }
      expect(instanceIds.size).toBe(count);
      expect(connectionInstances).toBe(count);
    } finally {
      stompGate = undefined;
      await Promise.all(clients.map(client => client.close()));
      await booted.close();
    }
  });

  it("should reuse controller state within one connection and isolate another connection", async () => {
    const booted = await bootStomp();
    const [firstClient, secondClient] = await Promise.all([
      StompClient.connect(booted.port),
      StompClient.connect(booted.port)
    ]);
    try {
      await firstClient.connectOk("alpha");
      await secondClient.connectOk("beta");
      firstClient.sendFrame("SUBSCRIBE", {id: "a", destination: "/topic/reply-a", receipt: "sub-a"});
      await firstClient.next();
      secondClient.sendFrame("SUBSCRIBE", {id: "b", destination: "/topic/reply-b", receipt: "sub-b"});
      await secondClient.next();

      firstClient.sendFrame("SEND", {destination: "/app/iso", "reply-to": "/topic/reply-a"}, "one");
      const first = JSON.parse((await firstClient.next()).body.toString("utf8"));
      firstClient.sendFrame("SEND", {destination: "/app/iso", "reply-to": "/topic/reply-a"}, "two");
      const second = JSON.parse((await firstClient.next()).body.toString("utf8"));
      secondClient.sendFrame("SEND", {destination: "/app/iso", "reply-to": "/topic/reply-b"}, "three");
      const third = JSON.parse((await secondClient.next()).body.toString("utf8"));

      expect(first.instanceId).toBe(second.instanceId);
      expect(first.tenant).toBe("alpha");
      expect(second.text).toBe("two");
      expect(third.instanceId).not.toBe(first.instanceId);
      expect(third.tenant).toBe("beta");
    } finally {
      await Promise.all([firstClient.close(), secondClient.close()]);
      await booted.close();
    }
  });

  it("should build a fresh controller after a disconnect and reconnect", async () => {
    const booted = await bootStomp();
    const first = await StompClient.connect(booted.port);
    await first.connectOk("first");
    first.sendFrame("SUBSCRIBE", {id: "s", destination: "/topic/reply-one", receipt: "sub-one"});
    await first.next();
    first.sendFrame("SEND", {destination: "/app/iso", "reply-to": "/topic/reply-one"}, "one");
    const one = JSON.parse((await first.next()).body.toString("utf8"));
    await first.close();
    await settle(20);

    const second = await StompClient.connect(booted.port);
    try {
      await second.connectOk("second");
      second.sendFrame("SUBSCRIBE", {id: "s", destination: "/topic/reply-two", receipt: "sub-two"});
      await second.next();
      second.sendFrame("SEND", {destination: "/app/iso", "reply-to": "/topic/reply-two"}, "two");
      const two = JSON.parse((await second.next()).body.toString("utf8"));
      expect(two.tenant).toBe("second");
      expect(two.instanceId).not.toBe(one.instanceId);
      expect(connectionInstances).toBe(2);
    } finally {
      await second.close();
      await booted.close();
    }
  });
});
