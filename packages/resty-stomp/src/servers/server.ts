import {Logger, ModuleInjector, SyncModuleInjector} from "@typeix/resty";
import {Server as HTTPServer} from "http";
import {Server as HTTPSServer} from "https";
import {createStompHandler, getStompDefinitions} from "../helpers";
import {StompHub, StompHubOptions} from "../session/hub";
import {BrokerRelay} from "../broker/relay";
import {StompClient} from "../broker/client";
import {BrokerConfig, MessageRouter} from "../broker/types";
import {mergeStompConfiguration, stompConfigurationOf} from "../decorators/configuration";
import {SocketOptions} from "../decorators/stomp";

/**
 * @since 9.2.0
 * @interface
 * @name StompServerConfig
 *
 * @description
 * What `pipeStomp` accepts.
 *
 * Everything here is a default for the whole application; a `@StompController` may override `path`,
 * `socketOptions`, `heartbeat` and `maxFrameSize` for itself.
 */
export interface StompServerConfig extends StompHubOptions {
  /** default websocket path, defaults to `/stomp` */
  path?: string;
  /** server identification sent in `CONNECTED`, defaults to `typeix-resty-stomp/9.2.0` */
  serverHeader?: string;
  /** heart-beat offered in `cx,cy` milliseconds, defaults to `0,0` (disabled) */
  heartbeat?: [number, number];
  /** largest frame accepted, defaults to 1 MiB */
  maxFrameSize?: number;
  /** options forwarded to every `WebSocketServer` */
  socketOptions?: SocketOptions;
  /** use the synchronous injector, defaults to the async one like resty */
  useSyncInjector?: boolean;
  /**
   * Forward to an external STOMP broker instead of routing in process.
   *
   * Set it and `/topic` and `/queue` are owned by the broker: durable queues, redelivery, and several
   * instances of the application sharing one queue. Leave it out and `StompHub` keeps everything in
   * process, which is fine for a single instance.
   *
   * A relay takes precedence over a `StompHub` declared in `shared_providers`, because two routers
   * cannot both own a subscription.
   */
  relay?: BrokerConfig;
}

/**
 * The hub the application declared, when there is one.
 * @param injector module injector
 */
function resolveHub(injector: any): StompHub | undefined {
  try {
    return injector.get(StompHub) as StompHub;
  } catch {
    return undefined;
  }
}

/**
 * The router the application should use.
 *
 * A `relay` wins, because the broker has to own subscriptions for a queue to be shared between
 * instances. Without a relay a `StompHub` declared in `shared_providers` is reused — `has` only looks
 * at the current injector while `get` walks up, so the probe uses `get`, otherwise a declared hub
 * would be missed and shadowed.
 *
 * @param config server configuration
 * @param injector module injector
 * @param logger framework logger
 */
async function routerOf(
  config: StompServerConfig | undefined,
  injector: any,
  logger: Logger
): Promise<MessageRouter> {
  if (config?.relay !== undefined) {
    const relay = new BrokerRelay(new StompClient(config.relay), config.relay, error =>
      logger.error({message: "stomp broker relay", error: error.message})
    );
    await relay.start();
    logger.debug(`stomp relay connected to ${config.relay.url}`);
    return relay;
  }
  const declared = resolveHub(injector);
  const hub = declared ?? new StompHub(config);
  if (declared === undefined) {
    injector.set(StompHub, hub);
  }
  return hub;
}

/**
 * @since 9.2.0
 * @function
 * @name pipeStomp
 *
 * @description
 * Mount every `@StompController` of an application.
 *
 * Called after `pipeServer(server, Application)`, exactly like `pipeWebSocket`. It reads the module
 * injector that `pipeServer` stored on the root class, so nothing about the bootstrap has to change.
 *
 * The `StompHub` is resolved from the injector when the application declared one, which makes it
 * replaceable — a subclass can override routing — and created and registered otherwise. A hub already
 * registered is reused, never duplicated.
 *
 * @param server http or https server
 * @param Class the root module, already passed to `pipeServer`
 * @param config server configuration; merged over `@StompConfiguration` and wins on every key
 * @returns the module injector, so the call chains like `pipeWebSocket`
 * @throws Error when `pipeServer` was not called first
 *
 * @example
 * const server = createServer();
 * await pipeServer(server, Application);
 * await pipeStomp(server, Application);
 * server.listen(3000);
 */
export async function pipeStomp(
  server: HTTPServer | HTTPSServer,
  Class: Function,
  config?: StompServerConfig
): Promise<SyncModuleInjector | ModuleInjector> {
  /**
   * `@StompConfiguration` is the declarative path, an explicit argument the imperative one. The
   * argument wins, which is what allows a second mount on another path or a test with tighter limits
   * without editing the class.
   */
  const effective = mergeStompConfiguration(stompConfigurationOf(Class), config);
  const MODULE_INJECTOR = "@typeix:moduleInjector";
  if (!Reflect.has(Class, MODULE_INJECTOR)) {
    throw new Error("Rest application server must be initialized, please use await pipeServer(server, Application) first");
  }
  const moduleInjector: SyncModuleInjector | ModuleInjector = Reflect.get(Class, MODULE_INJECTOR);
  const injector = moduleInjector.getInjector(Class);
  const logger = injector.get(Logger);
  const router = await routerOf(effective, injector, logger);
  /**
   * A broker session belongs to the server: closing the http server must close the outbound
   * connection too, otherwise a test, a lambda invocation or a graceful shutdown leaks a socket.
   */
  if (effective.relay !== undefined) {
    server.on("close", () => (router as BrokerRelay).close());
  }
  const logControllers = logger.isLevelEnabled("debug");
  for (const definition of getStompDefinitions(moduleInjector)) {
    const socketInjector = moduleInjector.getInjector(definition.module!.provider);
    /** per controller logging is debug level, the same decision resty uses at boot */
    if (logControllers) {
      logger.debug(`Create stomp endpoint for controller ${definition.controller.provider.provide.name}`);
    }
    await createStompHandler(server, socketInjector, definition, effective, router);
  }
  return moduleInjector;
}
