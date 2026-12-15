import {createServer} from "http";
import {AddressInfo} from "net";
type Client = any;
type IMessage = any;
type StompSubscription = any;
const stompjs: any = require("@stomp/stompjs");
import {Inject, pipeServer, RootModule} from "@typeix/resty";
import {Destination, FrameBody, OnConnect, StompController} from "../decorators";
import {StompHub, StompLink} from "../session";
import {pipeStomp} from "../servers/server";

@StompController({path: "/interop"})
class InteropController {
  @Inject() link: StompLink;
  @Inject() hub: StompHub;

  @OnConnect()
  connect(): object {
    return {user: "interop"};
  }

  @Destination("/app/echo")
  echo(@FrameBody("utf8") text: string): void {
    this.link.send("/topic/echo", {echo: text});
  }

  @Destination("/app/job")
  job(@FrameBody("utf8") text: string): void {
    this.hub.publish("/queue/jobs", text);
  }
}

@RootModule({shared_providers: [], controllers: [InteropController]})
class Application {
}

/**
 * A message waiter that never depends on wall clock ordering more than it must.
 */
function nextMessage(client: Client, path: string): Promise<IMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out on ${path}`)), 3000);
    const subscription: StompSubscription = client.subscribe(path, message => {
      clearTimeout(timer);
      subscription.unsubscribe();
      resolve(message);
    });
  });
}

describe("interop with a real @stomp/stompjs client", () => {
  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    await pipeServer(server, Application);
    await pipeStomp(server, Application);
    await new Promise<void>(resolve => server.listen(0, () => resolve()));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  function clientOf(): Client {
    return new stompjs.Client({
      brokerURL: `ws://127.0.0.1:${port}/interop`,
      reconnectDelay: 0,
      heartbeatIncoming: 0,
      heartbeatOutgoing: 0
    });
  }

  it("should connect, subscribe and receive a message", async () => {
    const client = clientOf();
    await client.activate();
    await new Promise<void>(resolve => {
      const timer = setInterval(() => {
        if (client.connected) {
          clearInterval(timer);
          resolve();
        }
      }, 10);
    });
    const waiting = nextMessage(client, "/topic/echo");
    client.publish({destination: "/app/echo", body: "hello interop"});
    const message = await waiting;
    expect(JSON.parse(message.body)).toEqual({echo: "hello interop"});
    await client.deactivate();
  });

  it("should deliver a queue message to the client", async () => {
    const client = clientOf();
    await client.activate();
    await new Promise<void>(resolve => {
      const timer = setInterval(() => {
        if (client.connected) {
          clearInterval(timer);
          resolve();
        }
      }, 10);
    });
    const waiting = nextMessage(client, "/queue/jobs");
    client.publish({destination: "/app/job", body: "job from interop"});
    const message = await waiting;
    expect(message.body).toBe("job from interop");
    await client.deactivate();
  });

  it("should answer a receipt request", async () => {
    const client = clientOf();
    await client.activate();
    await new Promise<void>(resolve => {
      const timer = setInterval(() => {
        if (client.connected) {
          clearInterval(timer);
          resolve();
        }
      }, 10);
    });
    const receipt = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no receipt")), 3000);
      client.watchForReceipt("r-1", frame => {
        clearTimeout(timer);
        resolve(frame.headers["receipt-id"]);
      });
      client.publish({destination: "/app/echo", body: "with receipt", headers: {receipt: "r-1"}});
    });
    expect(receipt).toBe("r-1");
    await client.deactivate();
  });
});
