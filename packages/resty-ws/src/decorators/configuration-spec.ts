import {Inject, Logger, pipeServer, RootModule} from "@typeix/resty";
import {createServer} from "http";
import {AddressInfo, WebSocket} from "ws";
import {Args, Subscribe, WebSocketController} from "./index";
import {
  WebSocketConfiguration,
  mergeWebSocketConfiguration,
  webSocketConfigurationOf
} from "./configuration";
import {pipeWebSocket} from "../servers/server";

jest.useRealTimers();
const envTimeout = parseInt(process.env.TEST_TIMEOUT ?? "", 10);
const asyncTimeout = envTimeout || 3000;

describe("@WebSocketConfiguration declaration", () => {

  it("should publish the configuration", () => {
    @WebSocketConfiguration({hartBeatTimeout: 15000, useSyncInjector: true})
    class Application {
    }
    expect(webSocketConfigurationOf(Application)?.hartBeatTimeout).toBe(15000);
    expect(webSocketConfigurationOf(Application)?.useSyncInjector).toBe(true);
  });

  it("should answer undefined without the decorator", () => {
    class Bare {
    }
    expect(webSocketConfigurationOf(Bare)).toBeUndefined();
  });

  it("should copy the object", () => {
    const config = {hartBeatTimeout: 1000};
    @WebSocketConfiguration(config)
    class Target {
    }
    config.hartBeatTimeout = 2000;
    expect(webSocketConfigurationOf(Target)?.hartBeatTimeout).toBe(1000);
  });

  it("should accept an empty configuration", () => {
    @WebSocketConfiguration()
    class Target {
    }
    expect(webSocketConfigurationOf(Target)).toEqual({});
  });
});

describe("@WebSocketConfiguration validation", () => {

  it("should reject a zero heartbeat", () => {
    expect(() => WebSocketConfiguration({hartBeatTimeout: 0}))
      .toThrow(/hartBeatTimeout must be a positive integer in milliseconds, received 0/);
  });

  it("should reject a negative or fractional heartbeat", () => {
    expect(() => WebSocketConfiguration({hartBeatTimeout: -1}))
      .toThrow(/hartBeatTimeout must be a positive integer/);
    expect(() => WebSocketConfiguration({hartBeatTimeout: 1.5}))
      .toThrow(/hartBeatTimeout must be a positive integer/);
  });

  it("should reject a non boolean useSyncInjector", () => {
    expect(() => WebSocketConfiguration({useSyncInjector: "yes"} as any))
      .toThrow(/useSyncInjector must be a boolean/);
  });

  it("should reject a non object", () => {
    expect(() => WebSocketConfiguration(null as any)).toThrow(/configuration must be an object/);
  });
});

describe("mergeWebSocketConfiguration", () => {

  it("should answer an empty object when neither is given", () => {
    expect(mergeWebSocketConfiguration(undefined, undefined)).toEqual({});
  });

  it("should let the explicit configuration win per key", () => {
    const merged = mergeWebSocketConfiguration({hartBeatTimeout: 1000, useSyncInjector: true}, {hartBeatTimeout: 2000});
    expect(merged.hartBeatTimeout).toBe(2000);
    expect(merged.useSyncInjector).toBe(true);
  });

  it("should keep the declared configuration when the argument is absent", () => {
    expect(mergeWebSocketConfiguration({useSyncInjector: true}, undefined)).toEqual({useSyncInjector: true});
  });

  it("should answer undefined when the argument clears a key", () => {
    const merged = mergeWebSocketConfiguration({hartBeatTimeout: 1000}, {hartBeatTimeout: undefined});
    expect(merged.hartBeatTimeout).toBeUndefined();
  });
});

describe("@typeix/resty-ws root barrel", () => {
  /**
   * The package root re-exports its decorators with `export *`, so a name shared by two of its
   * modules silently drops one. `@typeix/resty-socket-io` exports a `pipeWebSocket` too, which is
   * why this decorator carries the `WebSocket` prefix instead of a second `ServerConfig`.
   */
  it("should resolve the configuration surface from the package root", () => {
    const root = require("../index");
    expect(typeof root.WebSocketConfiguration).toBe("function");
    expect(typeof root.webSocketConfigurationOf).toBe("function");
    expect(typeof root.mergeWebSocketConfiguration).toBe("function");
    expect(typeof root.pipeWebSocket).toBe("function");
    expect(root.WEBSOCKET_CONFIGURATION).toBe("@typeix:websocket:configuration");
  });
});

describe("pipeWebSocket reads the decorator", () => {

  @WebSocketController({socketOptions: {path: "/ws"}})
  class ChatController {

    @Inject() logger: Logger;

    @Subscribe("message")
    onMessage(@Args() args: [any]) {
      this.logger.info(args[0]);
    }
  }

  it("should use the declared heartbeat interval", async () => {
    @WebSocketConfiguration({hartBeatTimeout: 100})
    @RootModule({shared_providers: [], controllers: [ChatController]})
    class Application {
    }

    const server = createServer();
    await pipeServer(server, Application);
    await pipeWebSocket(server, Application);
    const pings: Array<any> = [];
    await new Promise(resolve => {
      server.listen(0, () => {
        const address: AddressInfo = <AddressInfo>server.address();
        const socket = new WebSocket(`ws://localhost:${address.port}/ws`);
        socket.on("ping", () => pings.push(true));
        socket.on("open", () => socket.send("hello"));
        setTimeout(() => {
          socket.terminate();
          server.close();
          resolve(true);
        }, asyncTimeout);
      });
    });
    expect(pings.length).toBeGreaterThanOrEqual(1);
  });

  it("should let the argument override the declared heartbeat", async () => {
    @WebSocketConfiguration({hartBeatTimeout: 100})
    @RootModule({shared_providers: [], controllers: [ChatController]})
    class Application {
    }

    const server = createServer();
    await pipeServer(server, Application);
    /** the argument wins, so the declared 100ms interval cannot fire inside the window */
    await pipeWebSocket(server, Application, {hartBeatTimeout: 60000});
    const pings: Array<any> = [];
    await new Promise(resolve => {
      server.listen(0, () => {
        const address: AddressInfo = <AddressInfo>server.address();
        const socket = new WebSocket(`ws://localhost:${address.port}/ws`);
        socket.on("ping", () => pings.push(true));
        socket.on("open", () => socket.send("hello"));
        setTimeout(() => {
          socket.terminate();
          server.close();
          resolve(true);
        }, 500);
      });
    });
    expect(pings).toHaveLength(0);
  });
});
