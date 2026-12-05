import {createServer} from "http";
import {AddressInfo} from "net";
import {WebSocket} from "ws";
import {pipeServer, RootModule} from "@typeix/resty";
import {
  STOMP_CONFIGURATION,
  StompConfiguration,
  mergeStompConfiguration,
  stompConfigurationOf
} from "./configuration";
import {Destination, FrameBody, OnConnect, StompController} from "./index";
import {pipeStomp} from "../servers/server";
import {FrameBuffer, StompFrame, writeFrame} from "../protocol";
import {StompHub} from "../session/hub";

@StompController({})
class PlainStompController {
  @OnConnect()
  connect(): object {
    return {};
  }

  @Destination("/app/ping")
  ping(@FrameBody("utf8") body: string): void {
    void body;
  }
}

@StompConfiguration({
  path: "/ws",
  serverHeader: "declared/1.0.0",
  maxFrameSize: 2048,
  heartbeat: [1000, 2000],
  maxQueueDepth: 7,
  socketOptions: {maxPayload: 8192, perMessageDeflate: false}
})
@RootModule({shared_providers: [], controllers: [PlainStompController]})
class DeclaredApplication {
}

@RootModule({shared_providers: [], controllers: [PlainStompController]})
class BareApplication {
}

/**
 * Open a client and read the `CONNECTED` frame.
 * @param port server port
 * @param path websocket path
 */
function connect(
  port: number,
  path: string,
  heartbeat = "0,0"
): Promise<{socket: WebSocket; frame: StompFrame; close: () => Promise<void>}> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    const buffer = new FrameBuffer();
    socket.on("error", reject);
    socket.on("open", () => {
      socket.send(writeFrame({
        command: "CONNECT",
        headers: {"accept-version": "1.2", host: "x", "heart-beat": heartbeat},
        body: Buffer.alloc(0)
      }));
    });
    socket.on("message", (data: Buffer) => {
      for (const chunk of buffer.push(Buffer.isBuffer(data) ? data : Buffer.from(data))) {
        if (chunk.kind === "frame") {
          resolve({
            socket,
            frame: chunk.frame,
            close: () => new Promise<void>(done => {
              socket.once("close", () => done());
              socket.close();
            })
          });
        }
      }
    });
  });
}

async function withServer(
  Application: Function,
  config: any,
  body: (port: number) => Promise<void>
): Promise<void> {
  const server = createServer();
  await pipeServer(server, Application);
  await pipeStomp(server, Application, config);
  await new Promise<void>(resolve => server.listen(0, () => resolve()));
  try {
    await body((server.address() as AddressInfo).port);
  } finally {
    /**
     * An assertion that throws inside `body` leaves its socket open, and `close()` then waits for it
     * forever. Dropping the connections first turns a failing test into a failure instead of a hang.
     */
    server.closeAllConnections?.();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe("@StompConfiguration declaration", () => {

  it("should publish the configuration as metadata", () => {
    const declared = stompConfigurationOf(DeclaredApplication);
    expect(declared?.path).toBe("/ws");
    expect(declared?.maxQueueDepth).toBe(7);
  });

  it("should answer undefined for a class without the decorator", () => {
    expect(stompConfigurationOf(BareApplication)).toBeUndefined();
  });

  it("should copy the object so a later mutation cannot change it", () => {
    const config: any = {path: "/a"};
    @StompConfiguration(config)
    class Target {
    }
    config.path = "/b";
    expect(stompConfigurationOf(Target)?.path).toBe("/a");
  });

  it("should store the metadata under the documented key", () => {
    expect(Reflect.getMetadata(STOMP_CONFIGURATION, DeclaredApplication)).toBeTruthy();
  });
});

describe("@StompConfiguration validation", () => {

  it("should accept an empty configuration", () => {
    expect(() => StompConfiguration()).not.toThrow();
  });

  it("should reject a malformed heartbeat", () => {
    expect(() => StompConfiguration({heartbeat: [1000] as any})).toThrow(/heartbeat must be a \[send, receive\] pair/);
    expect(() => StompConfiguration({heartbeat: [-1, 1000]})).toThrow(/must be finite and not negative/);
    expect(() => StompConfiguration({heartbeat: ["a", "b"] as any})).toThrow(/must be finite and not negative/);
  });

  it("should reject a non positive limit", () => {
    expect(() => StompConfiguration({maxFrameSize: 0})).toThrow(/maxFrameSize must be a positive integer/);
    expect(() => StompConfiguration({maxInFlight: -5})).toThrow(/maxInFlight must be a positive integer/);
    expect(() => StompConfiguration({maxQueueDepth: 1.5})).toThrow(/maxQueueDepth must be a positive integer/);
  });

  it("should reject an unknown overflow policy", () => {
    expect(() => StompConfiguration({queueOverflow: "explode" as any}))
      .toThrow(/queueOverflow must be "reject" or "drop-oldest"/);
  });

  it("should reject a path without a leading slash", () => {
    expect(() => StompConfiguration({path: "ws"})).toThrow(/path must start with "\/"/);
    expect(() => StompConfiguration({queuePrefix: "jobs"})).toThrow(/queuePrefix must start with "\/"/);
    expect(() => StompConfiguration({topicPrefix: "events"})).toThrow(/topicPrefix must start with "\/"/);
  });

  it("should reject an unusable broker url", () => {
    expect(() => StompConfiguration({relay: {url: "tcp://host"}})).toThrow(/not supported/);
    expect(() => StompConfiguration({relay: {url: ""}})).toThrow(/not supported/);
  });
});

describe("mergeStompConfiguration", () => {

  it("should return an empty object when neither is given", () => {
    expect(mergeStompConfiguration(undefined, undefined)).toEqual({});
  });

  it("should return the declared configuration unchanged", () => {
    expect(mergeStompConfiguration({path: "/a"}, undefined)).toEqual({path: "/a"});
  });

  it("should let the explicit configuration win per key", () => {
    expect(mergeStompConfiguration({path: "/a", maxFrameSize: 1024}, {maxFrameSize: 2048}))
      .toEqual({path: "/a", maxFrameSize: 2048});
  });

  it("should merge socketOptions instead of replacing them", () => {
    const merged = mergeStompConfiguration(
      {socketOptions: {perMessageDeflate: false, maxPayload: 1024}},
      {socketOptions: {maxPayload: 2048}}
    );
    expect(merged.socketOptions).toEqual({perMessageDeflate: false, maxPayload: 2048});
  });

  it("should replace a relay whole", () => {
    const merged = mergeStompConfiguration(
      {relay: {url: "stomp://a:61613", login: "declared"}},
      {relay: {url: "stomp://b:61613"}}
    );
    /** a url from one and credentials from the other is never what anyone means */
    expect(merged.relay).toEqual({url: "stomp://b:61613"});
  });

  it("should keep a declared relay when the override has none", () => {
    expect(mergeStompConfiguration({relay: {url: "stomp://a:61613"}}, {}).relay)
      .toEqual({url: "stomp://a:61613"});
  });

  it("should not invent an empty socketOptions key", () => {
    expect(mergeStompConfiguration({path: "/a"}, undefined).socketOptions).toBeUndefined();
  });
});

describe("@StompConfiguration applied by pipeStomp", () => {

  it("should mount on the declared path and report the declared server header", async () => {
    await withServer(DeclaredApplication, undefined, async port => {
      const client = await connect(port, "/ws", "1000,1000");
      expect(client.frame.command).toBe("CONNECTED");
      expect(client.frame.headers.server).toBe("declared/1.0.0");
      /** declared [1000, 2000], client asked "1000,1000": send=max(1000,1000), receive=max(1000,2000) */
      expect(client.frame.headers["heart-beat"]).toBe("1000,2000");
      await client.close();
    });
  });

  it("should enforce the declared maxFrameSize", async () => {
    await withServer(DeclaredApplication, undefined, async port => {
      const client = await connect(port, "/ws");
      try {
        client.socket.send(writeFrame({
          command: "SEND",
          headers: {destination: "/app/ping"},
          body: Buffer.from("x".repeat(4096))
        }));
        const error = await new Promise<StompFrame>(resolve => {
          const buffer = new FrameBuffer();
          client.socket.on("message", (data: Buffer) => {
            for (const chunk of buffer.push(Buffer.isBuffer(data) ? data : Buffer.from(data))) {
              if (chunk.kind === "frame" && chunk.frame.command === "ERROR") {
                resolve(chunk.frame);
              }
            }
          });
        });
        expect(error.headers.message).toMatch(/frame exceeds 2048 bytes/);
      } finally {
        await client.close();
      }
    });
  });

  it("should build the router from the declared configuration", async () => {
    await withServer(DeclaredApplication, undefined, async () => {
      const injector: any = (DeclaredApplication as any)["@typeix:moduleInjector"].getInjector(DeclaredApplication);
      expect((injector.get(StompHub) as any).options.maxQueueDepth).toBe(7);
    });
  });

  it("should let an explicit argument override the declaration", async () => {
    await withServer(DeclaredApplication, {path: "/override", serverHeader: "override/2.0.0"}, async port => {
      const client = await connect(port, "/override");
      expect(client.frame.headers.server).toBe("override/2.0.0");
      /** untouched keys still come from the declaration */
      expect(client.frame.headers["heart-beat"]).toBe("0,0");
      await client.close();
    });
  });

  it("should let an explicit argument override a router option", async () => {
    /** its own root class: the hub lives on the module injector, which is per class */
    @StompConfiguration({path: "/router", maxQueueDepth: 7})
    @RootModule({shared_providers: [], controllers: [PlainStompController]})
    class RouterApplication {
    }
    await withServer(RouterApplication, {maxQueueDepth: 3}, async () => {
      const injector: any = (RouterApplication as any)["@typeix:moduleInjector"].getInjector(RouterApplication);
      expect((injector.get(StompHub) as any).options.maxQueueDepth).toBe(3);
    });
  });

  it("should create the router once per root module and reuse it", async () => {
    /** a second pipeStomp on the same class finds the hub already registered and keeps it */
    @StompConfiguration({path: "/reuse", maxQueueDepth: 11})
    @RootModule({shared_providers: [], controllers: [PlainStompController]})
    class ReuseApplication {
    }
    await withServer(ReuseApplication, undefined, async () => {
      const injector: any = (ReuseApplication as any)["@typeix:moduleInjector"].getInjector(ReuseApplication);
      expect((injector.get(StompHub) as any).options.maxQueueDepth).toBe(11);
    });
    await withServer(ReuseApplication, {maxQueueDepth: 99}, async () => {
      const injector: any = (ReuseApplication as any)["@typeix:moduleInjector"].getInjector(ReuseApplication);
      /** the first configuration already built the router, so the later option cannot apply */
      expect((injector.get(StompHub) as any).options.maxQueueDepth).toBe(11);
    });
  });

  it("should fall back to the defaults without a decorator or an argument", async () => {
    await withServer(BareApplication, undefined, async port => {
      const client = await connect(port, "/stomp");
      expect(client.frame.headers.server).toBe("typeix-resty-stomp/9.2.0");
      await client.close();
    });
  });
});
