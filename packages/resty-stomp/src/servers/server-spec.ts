import {createServer, IncomingMessage} from "http";
import {AddressInfo} from "net";
import {WebSocket} from "ws";
import {Controller, GET, IAfterConstruct, Inject, Logger, pipeServer, RootModule} from "@typeix/resty";
import {
  Destination,
  Frame,
  FrameBody,
  FrameHeader,
  FrameHeaders,
  FrameParam,
  OnConnect,
  OnDisconnect,
  OnSubscribe,
  OnStompError,
  StompController,
  StompHub,
  StompLink
} from "../index";
import {pipeStomp} from "../servers/server";
import {createStompHandler, getStompDefinitions} from "../helpers/server";

const attempts: Array<string> = [];
const log: Array<string> = [];

@StompController({path: "/stomp"})
class ChatStompController implements IAfterConstruct {
  @Inject() link: StompLink;
  @Inject() hub: StompHub;
  @Inject() logger: Logger;

  afterConstruct(): void {
    log.push("afterConstruct");
  }

  @OnConnect()
  connect(@FrameHeaders() headers: Record<string, string>): object {
    if (headers.login === "blocked") {
      throw new Error("Account is blocked");
    }
    return {user: headers.login ?? "guest"};
  }

  @OnSubscribe("/topic/**")
  subscribed(@FrameHeader("destination") destination: string): void {
    log.push(`subscribe:${destination}`);
  }

  @Destination("/app/chat.send")
  send(@FrameBody("utf8") text: string, @FrameHeader("receipt") receipt: string): void {
    attempts.push(`send:${text}:${receipt ?? ""}`);
    this.link.send("/topic/chat", {from: this.link.attributes.user, text});
  }

  @Destination("/app/rooms/<room>/messages")
  room(@FrameParam("room") room: string, @FrameBody("utf8") text: string): void {
    this.hub.publish(`/topic/room.${room}`, {room, text});
  }

  @Destination("/app/echo")
  echo(@Frame() frame: any, @FrameBody() body: Buffer): void {
    /** `reply` writes on the frame's `reply-to`; `receipt` answers its `receipt` header */
    this.link.reply(frame, body);
    this.link.receipt(frame);
  }

  @Destination("/app/queue.send")
  queueSend(@FrameBody("utf8") text: string): void {
    this.hub.publish("/queue/jobs", text);
  }

  @Destination("/app/boom")
  boom(): void {
    throw new Error("handler exploded");
  }

  @OnDisconnect()
  bye(): void {
    log.push("disconnect");
  }

  @OnStompError()
  failed(err: Error): void {
    log.push(`error:${err.message}`);
  }
}

@StompController({path: "/worker"})
class WorkerStompController {
  @Inject() hub: StompHub;
  @Inject() link: StompLink;

  @OnConnect()
  connect(): object {
    return {user: "worker"};
  }

  @Destination("/app/job")
  job(@FrameBody("utf8") text: string): void {
    this.hub.publish("/queue/jobs", text);
  }
}

@Controller({path: "/health"})
class HealthController {
  @GET()
  read(): object {
    return {ok: true};
  }
}

@RootModule({shared_providers: [], controllers: [ChatStompController, WorkerStompController, HealthController]})
class Application {
}

class Client {
  private readonly buffer: import("../protocol/buffer").FrameBuffer;
  private readonly received: Array<any> = [];
  private readonly waiters: Array<() => void> = [];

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

  static connect(port: number, path = "/stomp"): Promise<Client> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
      socket.once("open", () => resolve(new Client(socket)));
      socket.once("error", reject);
    });
  }

  send(text: string): void {
    this.socket.send(text);
  }

  sendFrame(command: string, headers: Record<string, string>, body = ""): void {
    const {writeFrame} = require("../protocol/codec");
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

  async connectOk(headers: Record<string, string> = {}): Promise<any> {
    this.sendFrame("CONNECT", {"accept-version": "1.2", host: "localhost", ...headers});
    return await this.next();
  }

  close(): Promise<void> {
    return new Promise(resolve => {
      this.socket.once("close", () => resolve());
      this.socket.close();
    });
  }
}

describe("stomp controller integration", () => {
  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    await pipeServer(server, Application);
    await pipeStomp(server, Application, {heartbeat: [0, 0]});
    await new Promise<void>(resolve => server.listen(0, () => resolve()));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it("should refuse to pipe before pipeServer", async () => {
    @RootModule({shared_providers: [], controllers: []})
    class Bare {
    }
    await expect(pipeStomp(createServer(), Bare)).rejects.toThrow(/pipeServer\(server, Application\) first/);
  });

  it("should build the controller through DI per connection", async () => {
    log.length = 0;
    const client = await Client.connect(port);
    const connected = await client.connectOk({login: "ada"});
    expect(connected.command).toBe("CONNECTED");
    expect(connected.headers.version).toBe("1.2");
    expect(log).toContain("afterConstruct");
    await client.close();
  });

  it("should answer CONNECTED with the negotiated version", async () => {
    const client = await Client.connect(port);
    client.sendFrame("CONNECT", {"accept-version": "1.1,1.0", host: "localhost"});
    const connected = await client.next();
    expect(connected.headers.version).toBe("1.1");
    await client.close();
  });

  it("should reject a version it does not speak", async () => {
    const client = await Client.connect(port);
    client.sendFrame("CONNECT", {"accept-version": "2.0", host: "localhost"});
    const error = await client.next();
    expect(error.command).toBe("ERROR");
    expect(error.headers.message).toMatch(/supported protocol versions/);
    await client.close();
  });

  it("should reject a connection when @OnConnect throws", async () => {
    const client = await Client.connect(port);
    client.sendFrame("CONNECT", {"accept-version": "1.2", host: "localhost", login: "blocked"});
    const error = await client.next();
    expect(error.command).toBe("ERROR");
    expect(error.headers.message).toBe("Account is blocked");
    await client.close();
  });

  it("should refuse a frame before CONNECT", async () => {
    const client = await Client.connect(port);
    client.sendFrame("SEND", {destination: "/app/chat.send"}, "early");
    const error = await client.next();
    expect(error.command).toBe("ERROR");
    expect(error.headers.message).toMatch(/before CONNECT/);
    await client.close();
  });

  it("should dispatch a SEND to its handler with the frame parameters", async () => {
    attempts.length = 0;
    const client = await Client.connect(port);
    await client.connectOk({login: "ada"});
    client.sendFrame("SEND", {destination: "/app/chat.send", receipt: "r-1"}, "hello");
    const receipt = await client.next();
    expect(receipt.command).toBe("RECEIPT");
    expect(receipt.headers["receipt-id"]).toBe("r-1");
    expect(attempts).toEqual(["send:hello:r-1"]);
    await client.close();
  });

  it("should capture a destination parameter", async () => {
    const client = await Client.connect(port);
    await client.connectOk();
    client.sendFrame("SUBSCRIBE", {id: "s1", destination: "/topic/room.red", receipt: "sub"});
    await client.next();
    client.sendFrame("SEND", {destination: "/app/rooms/red/messages"}, "hi room");
    const message = await client.next();
    expect(message.command).toBe("MESSAGE");
    expect(message.headers.destination).toBe("/topic/room.red");
    expect(JSON.parse(message.body.toString())).toEqual({room: "red", text: "hi room"});
    await client.close();
  });

  it("should fan a topic message out to every subscriber", async () => {
    const first = await Client.connect(port);
    const second = await Client.connect(port);
    await first.connectOk();
    await second.connectOk();
    first.sendFrame("SUBSCRIBE", {id: "a", destination: "/topic/chat", receipt: "sub"});
    await first.next();
    second.sendFrame("SUBSCRIBE", {id: "b", destination: "/topic/chat", receipt: "sub"});
    await second.next();
    first.sendFrame("SEND", {destination: "/app/chat.send"}, "broadcast");
    const [one, two] = await Promise.all([first.next(), second.next()]);
    expect(one.headers.destination).toBe("/topic/chat");
    expect(two.headers.destination).toBe("/topic/chat");
    expect(JSON.parse(one.body.toString()).text).toBe("broadcast");
    await first.close();
    await second.close();
  });

  it("should run @OnSubscribe before registering", async () => {
    log.length = 0;
    const client = await Client.connect(port);
    await client.connectOk();
    client.sendFrame("SUBSCRIBE", {id: "s", destination: "/topic/chat", receipt: "sub"});
    await client.next();
    expect(log).toContain("subscribe:/topic/chat");
    await client.close();
  });

  it("should answer UNSUBSCRIBE with a receipt", async () => {
    const client = await Client.connect(port);
    await client.connectOk();
    client.sendFrame("SUBSCRIBE", {id: "s", destination: "/topic/chat", receipt: "sub"});
    await client.next();
    client.sendFrame("UNSUBSCRIBE", {id: "s", receipt: "u-1"});
    const receipt = await client.next();
    expect(receipt.command).toBe("RECEIPT");
    expect(receipt.headers["receipt-id"]).toBe("u-1");
    await client.close();
  });

  it("should answer on reply-to and satisfy the receipt with @Frame()", async () => {
    const client = await Client.connect(port);
    await client.connectOk();
    client.sendFrame("SUBSCRIBE", {id: "s", destination: "/topic/echo", receipt: "sub"});
    await client.next();
    client.sendFrame("SEND", {
      destination: "/app/echo",
      "reply-to": "/topic/echo",
      receipt: "echo-receipt"
    }, "answered");
    /** the receipt is written after the reply, so the order is part of the contract */
    const message = await client.next();
    expect(message.command).toBe("MESSAGE");
    expect(message.headers.destination).toBe("/topic/echo");
    expect(message.body.toString()).toBe("answered");
    const receipt = await client.next();
    expect(receipt.command).toBe("RECEIPT");
    expect(receipt.headers["receipt-id"]).toBe("echo-receipt");
    await client.close();
  });

  it("should keep a binary body intact through @FrameBody()", async () => {
    const client = await Client.connect(port);
    await client.connectOk();
    client.sendFrame("SUBSCRIBE", {id: "s", destination: "/topic/echo", receipt: "sub"});
    await client.next();
    client.sendFrame("SEND", {
      destination: "/app/echo",
      "reply-to": "/topic/echo",
      "content-type": "application/octet-stream"
    }, "a\u0000b");
    const message = await client.next();
    expect(message.body.toString("utf8")).toBe("a\u0000b");
    await client.close();
  });

  it("should deliver a queue message to a subscriber", async () => {
    const client = await Client.connect(port);
    await client.connectOk();
    client.sendFrame("SUBSCRIBE", {id: "q", destination: "/queue/jobs", receipt: "sub"});
    await client.next();
    client.sendFrame("SEND", {destination: "/app/queue.send"}, "job-1");
    const message = await client.next();
    expect(message.headers.destination).toBe("/queue/jobs");
    expect(message.body.toString()).toBe("job-1");
    await client.close();
  });

  it("should turn a thrown handler error into ERROR and close", async () => {
    log.length = 0;
    const client = await Client.connect(port);
    await client.connectOk();
    client.sendFrame("SEND", {destination: "/app/boom"});
    const error = await client.next();
    expect(error.command).toBe("ERROR");
    expect(error.headers.message).toBe("handler exploded");
    expect(log).toContain("error:handler exploded");
    await client.close();
  });

  it("should answer an unknown destination with ERROR", async () => {
    const client = await Client.connect(port);
    await client.connectOk();
    client.sendFrame("SEND", {destination: "/app/nowhere"});
    const error = await client.next();
    expect(error.command).toBe("ERROR");
    expect(error.headers.message).toMatch(/no handler for destination/);
    await client.close();
  });

  it("should refuse transactions explicitly", async () => {
    const client = await Client.connect(port);
    await client.connectOk();
    client.sendFrame("BEGIN", {transaction: "t-1"});
    const error = await client.next();
    expect(error.command).toBe("ERROR");
    expect(error.headers.message).toMatch(/transactions are not supported/);
    await client.close();
  });

  it("should run @OnDisconnect on a DISCONNECT frame", async () => {
    log.length = 0;
    const client = await Client.connect(port);
    await client.connectOk();
    client.sendFrame("DISCONNECT", {receipt: "d-1"});
    const receipt = await client.next();
    expect(receipt.command).toBe("RECEIPT");
    await client.close();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(log).toContain("disconnect");
  });

  it("should mount a second controller on its own path", async () => {
    const client = await Client.connect(port, "/worker");
    const connected = await client.connectOk();
    expect(connected.command).toBe("CONNECTED");
    client.sendFrame("SEND", {destination: "/app/job"}, "from-worker");
    await client.close();
  });

  it("should report the negotiated heart-beat, not the offered one", async () => {
    const client = await Client.connect(port);
    client.sendFrame("CONNECT", {"accept-version": "1.2", host: "x", "heart-beat": "0,30000"});
    const connected = await client.next();
    /** nothing is offered by default, so the negotiation collapses to 0,0 */
    expect(connected.headers["heart-beat"]).toBe("0,0");
    await client.close();
  });

  it("should refuse an unknown ack mode", async () => {
    const client = await Client.connect(port);
    await client.connectOk();
    client.sendFrame("SUBSCRIBE", {id: "bad", destination: "/topic/chat", ack: "sometimes"});
    const error = await client.next();
    expect(error.command).toBe("ERROR");
    expect(error.headers.message).toMatch(/unknown ack mode "sometimes"/);
    await client.close();
  });

  it("should refuse two controllers claiming one path", async () => {
    @StompController({path: "/clash"})
    class FirstClashController {
    }
    @StompController({path: "/clash"})
    class SecondClashController {
    }
    @RootModule({shared_providers: [], controllers: [FirstClashController, SecondClashController]})
    class Clash {
    }
    const server2 = createServer();
    await pipeServer(server2, Clash);
    /** the dispatcher can only route an upgrade to one server, so the second would be unreachable */
    await expect(pipeStomp(server2, Clash)).rejects.toThrow(/already used by another @StompController/);
    await new Promise<void>(resolve => server2.close(() => resolve()));
  });

  it("should let a controller override the server socket options", async () => {
    /** a controller tightening `maxPayload` must win over the server default, not be ignored */
    @StompController({path: "/tight", socketOptions: {maxPayload: 2048}})
    class TightController {
    }
    @RootModule({shared_providers: [], controllers: [TightController]})
    class TightApplication {
    }
    const server3 = createServer();
    await pipeServer(server3, TightApplication);
    const moduleInjector: any = (TightApplication as any)["@typeix:moduleInjector"];
    const [definition] = getStompDefinitions(moduleInjector);
    const mounted = await createStompHandler(
      server3,
      moduleInjector.getInjector(definition.module!.provider),
      definition,
      {socketOptions: {maxPayload: 8192}},
      new StompHub()
    );
    /** controller value on top of the server value */
    expect((mounted.server as any).options.maxPayload).toBe(2048);
    mounted.server.close();
    await new Promise<void>(resolve => server3.close(() => resolve()));
  });

  it("should leave the http routes untouched", async () => {
    const response = await new Promise<string>(resolve => {
      const request = require("http").request({port, path: "/health"}, (res: IncomingMessage) => {
        const chunks: Array<Buffer> = [];
        res.on("data", chunk => chunks.push(chunk));
        res.on("end", () => resolve(Buffer.concat(chunks).toString()));
      });
      request.end();
    });
    expect(JSON.parse(response)).toEqual({ok: true});
  });
});
