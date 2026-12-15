import {Inject, Logger, pipeServer, RootModule} from "@typeix/resty";
import {createServer} from "http";
import {AddressInfo} from "net";
import {Manager, Socket as ClientSocket} from "socket.io-client";
import {Args, SocketIOController, Subscribe} from "./index";
import {
  SocketIOConfiguration,
  mergeSocketIOConfiguration,
  socketIOConfigurationOf
} from "./configuration";
import {pipeWebSocket} from "../servers/server";

const envTimeout = parseInt(process.env.TEST_TIMEOUT ?? "", 10);
const asyncTimeout = envTimeout || 3000;

describe("@SocketIOConfiguration declaration", () => {

  it("should publish the configuration", () => {
    @SocketIOConfiguration({hartBeatTimeout: 15000, socketOptions: {pingInterval: 10000}})
    class Application {
    }
    expect(socketIOConfigurationOf(Application)?.hartBeatTimeout).toBe(15000);
    expect(socketIOConfigurationOf(Application)?.socketOptions?.pingInterval).toBe(10000);
  });

  it("should answer undefined without the decorator", () => {
    class Bare {
    }
    expect(socketIOConfigurationOf(Bare)).toBeUndefined();
  });

  it("should copy the object and socketOptions", () => {
    const config = {socketOptions: {pingInterval: 1000}};
    @SocketIOConfiguration(config)
    class Target {
    }
    config.socketOptions.pingInterval = 2000;
    expect(socketIOConfigurationOf(Target)?.socketOptions?.pingInterval).toBe(1000);
  });

  it("should accept an empty configuration", () => {
    @SocketIOConfiguration()
    class Target {
    }
    expect(socketIOConfigurationOf(Target)).toEqual({});
  });
});

describe("@SocketIOConfiguration validation", () => {

  it("should reject a zero heartbeat", () => {
    expect(() => SocketIOConfiguration({hartBeatTimeout: 0}))
      .toThrow(/hartBeatTimeout must be a positive integer in milliseconds, received 0/);
  });

  it("should reject a negative or fractional heartbeat", () => {
    expect(() => SocketIOConfiguration({hartBeatTimeout: -1}))
      .toThrow(/hartBeatTimeout must be a positive integer/);
    expect(() => SocketIOConfiguration({hartBeatTimeout: 1.5}))
      .toThrow(/hartBeatTimeout must be a positive integer/);
  });

  it("should reject a non boolean useSyncInjector", () => {
    expect(() => SocketIOConfiguration({useSyncInjector: "yes"} as any))
      .toThrow(/useSyncInjector must be a boolean/);
  });

  it("should reject an array of socketOptions", () => {
    expect(() => SocketIOConfiguration({socketOptions: []} as any))
      .toThrow(/socketOptions must be a socket.io server options object/);
  });

  it("should reject a non object", () => {
    expect(() => SocketIOConfiguration(null as any)).toThrow(/configuration must be an object/);
  });
});

describe("mergeSocketIOConfiguration", () => {

  it("should answer an empty object when neither is given", () => {
    expect(mergeSocketIOConfiguration(undefined, undefined)).toEqual({});
  });

  it("should let the explicit configuration win per key", () => {
    const merged = mergeSocketIOConfiguration({hartBeatTimeout: 1000}, {hartBeatTimeout: 2000});
    expect(merged.hartBeatTimeout).toBe(2000);
  });

  it("should merge socketOptions one key at a time", () => {
    const merged = mergeSocketIOConfiguration(
      {socketOptions: {path: "/custom", pingInterval: 10000}},
      {socketOptions: {pingTimeout: 5000}}
    );
    expect(merged.socketOptions).toMatchObject({path: "/custom", pingInterval: 10000, pingTimeout: 5000});
  });

  it("should let the explicit argument replace one socketOptions key", () => {
    const merged = mergeSocketIOConfiguration(
      {socketOptions: {path: "/custom"}},
      {socketOptions: {path: "/other"}}
    );
    expect(merged.socketOptions?.path).toBe("/other");
  });

  it("should keep socketOptions when the argument sets nothing", () => {
    const merged = mergeSocketIOConfiguration({socketOptions: {path: "/custom"}}, {hartBeatTimeout: 100});
    expect(merged.socketOptions).toEqual({path: "/custom"});
  });

  it("should build socketOptions from the argument alone", () => {
    const merged = mergeSocketIOConfiguration(undefined, {socketOptions: {path: "/custom"}});
    expect(merged.socketOptions).toEqual({path: "/custom"});
  });
});

describe("@typeix/resty-socket-io root barrel", () => {
  /**
   * The package root re-exports its decorators with `export *`, so a name shared by two of its
   * modules silently drops one. `@typeix/resty-ws` exports a `pipeWebSocket` too, which is why this
   * decorator carries the `SocketIO` prefix instead of a second `ServerConfig`.
   */
  it("should resolve the configuration surface from the package root", () => {
    const root = require("../index");
    expect(typeof root.SocketIOConfiguration).toBe("function");
    expect(typeof root.socketIOConfigurationOf).toBe("function");
    expect(typeof root.mergeSocketIOConfiguration).toBe("function");
    expect(typeof root.pipeWebSocket).toBe("function");
    expect(root.SOCKETIO_CONFIGURATION).toBe("@typeix:socketio:configuration");
  });
});

/**
 * `path` is the observable socket option: it decides where the engine.io endpoint listens, so a
 * client that reaches one path and is refused on another proves which options the server was built
 * with. Answers `true` when the connection opens, `false` when it is refused.
 */
function connectOn(path: string, port: number): Promise<boolean> {
  return new Promise(resolve => {
    const manager = new Manager(`ws://localhost:${port}`, {path, transports: ["websocket"], reconnection: false});
    const socket: ClientSocket = manager.socket("/");
    let timer: NodeJS.Timeout;
    const settle = (result: boolean): void => {
      clearTimeout(timer);
      socket.disconnect();
      resolve(result);
    };
    timer = setTimeout(() => settle(false), asyncTimeout);
    socket.on("connect", () => settle(true));
    socket.on("connect_error", () => settle(false));
  });
}

describe("pipeWebSocket reads the decorator", () => {

  @SocketIOController()
  class ChatController {

    @Inject() logger: Logger;

    @Subscribe("message")
    onMessage(@Args() args: Array<any>) {
      this.logger.info(args.toString());
    }
  }

  @SocketIOController({socketOptions: {path: "/scoped"}})
  class ScopedController {

    @Inject() logger: Logger;

    @Subscribe("message")
    onMessage(@Args() args: Array<any>) {
      this.logger.info(args.toString());
    }
  }

  /** pipe the module, listen on an ephemeral port and hand back the port plus a teardown */
  const serve = async (Class: Function, config?: any): Promise<{port: number, close: () => void}> => {
    const server = createServer();
    await pipeServer(server, Class);
    await pipeWebSocket(server, Class, config);
    await new Promise<void>(resolve => server.listen(0, resolve));
    return {
      port: (server.address() as AddressInfo).port,
      close: () => {
        server.closeAllConnections();
        server.close();
      }
    };
  };

  it("should use the declared socketOptions", async () => {
    @SocketIOConfiguration({socketOptions: {path: "/custom"}})
    @RootModule({shared_providers: [], controllers: [ChatController]})
    class Application {
    }

    const {port, close} = await serve(Application);
    try {
      expect(await connectOn("/custom", port)).toBe(true);
      /** the engine.io default is not served, so the declared path is the one in effect */
      expect(await connectOn("/socket.io", port)).toBe(false);
    } finally {
      close();
    }
  });

  it("should keep a declared socketOptions key the argument does not set", async () => {
    @SocketIOConfiguration({socketOptions: {path: "/merged"}})
    @RootModule({shared_providers: [], controllers: [ChatController]})
    class Application {
    }

    /** only pingTimeout is overridden, so the declared path must survive the merge */
    const {port, close} = await serve(Application, {socketOptions: {pingTimeout: 5000}});
    try {
      expect(await connectOn("/merged", port)).toBe(true);
    } finally {
      close();
    }
  });

  it("should let the argument override a declared socketOptions key", async () => {
    @SocketIOConfiguration({socketOptions: {path: "/decorated"}})
    @RootModule({shared_providers: [], controllers: [ChatController]})
    class Application {
    }

    const {port, close} = await serve(Application, {socketOptions: {path: "/explicit"}});
    try {
      expect(await connectOn("/explicit", port)).toBe(true);
      expect(await connectOn("/decorated", port)).toBe(false);
    } finally {
      close();
    }
  });

  it("should let a controller win over the decorator and the argument", async () => {
    @SocketIOConfiguration({socketOptions: {path: "/decorated"}})
    @RootModule({shared_providers: [], controllers: [ScopedController]})
    class Application {
    }

    const {port, close} = await serve(Application, {socketOptions: {path: "/explicit"}});
    try {
      expect(await connectOn("/scoped", port)).toBe(true);
    } finally {
      close();
    }
  });
});
