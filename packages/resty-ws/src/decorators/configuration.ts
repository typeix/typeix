import {getMetadata} from "@typeix/metadata";
import type {ServerConfig} from "../servers/server";

/**
 * @since 9.6.0
 * @constant
 * @name WEBSOCKET_CONFIGURATION
 *
 * @description
 * Metadata key the decorator publishes under.
 *
 * Read with `getMetadata`, which answers `undefined` when the class carries no configuration, rather
 * than `getClassMetadata`, which throws.
 */
export const WEBSOCKET_CONFIGURATION = "@typeix:websocket:configuration";

/**
 * Reject a configuration that cannot work, at class definition time.
 *
 * The heartbeat interval has no off switch - `createSocketHandler` always pings on a timer - so a
 * zero would turn the timer into a busy loop rather than disabling it.
 *
 * @param config the configuration to check
 * @throws Error naming the option that is wrong
 */
function verifyConfiguration(config: ServerConfig): void {
  const fail = (option: string, problem: string): never => {
    throw new Error(`@WebSocketConfiguration: ${option} ${problem}`);
  };
  if (config.hartBeatTimeout !== undefined &&
    (!Number.isInteger(config.hartBeatTimeout) || config.hartBeatTimeout <= 0)) {
    fail("hartBeatTimeout", `must be a positive integer in milliseconds, received ${config.hartBeatTimeout}`);
  }
  if (config.useSyncInjector !== undefined && typeof config.useSyncInjector !== "boolean") {
    fail("useSyncInjector", `must be a boolean, received ${JSON.stringify(config.useSyncInjector)}`);
  }
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name WebSocketConfiguration
 *
 * @description
 * Declare the websocket transport configuration on the root module.
 *
 * `pipeWebSocket(server, Application)` then takes no configuration at all, which keeps the bootstrap
 * free of transport options and puts them next to the rest of the application's declarations - the
 * same shape `@GraphQLConfiguration`, `@StompConfiguration` and `@GrpcConfiguration` use.
 *
 * The decorator belongs on the class passed to **both** `pipeServer` and `pipeWebSocket`. Applying
 * it to a feature module has no effect, because `pipeWebSocket` only reads the root module.
 *
 * `pipeWebSocket(server, Class, config)` still accepts an explicit object. It is merged over the
 * decorator's values and wins per key.
 *
 * The name differs from `@SocketIOConfiguration` in `@typeix/resty-socket-io` on purpose: both
 * packages export a `pipeWebSocket`, and the two configurations are not interchangeable.
 *
 * @param config transport configuration
 * @returns `ClassDecorator`
 * @throws Error at declaration time for a value that cannot work
 *
 * @example
 * \@WebSocketConfiguration({hartBeatTimeout: 15000, useSyncInjector: true})
 * \@RootModule({shared_providers: [], controllers: [ChatController]})
 * class Application {}
 *
 * const server = createServer();
 * await pipeServer(server, Application);
 * await pipeWebSocket(server, Application);
 * server.listen(8080);
 */
export function WebSocketConfiguration(config: ServerConfig = {}): ClassDecorator {
  if (config === null || typeof config !== "object") {
    throw new Error("@WebSocketConfiguration: configuration must be an object");
  }
  verifyConfiguration(config);
  return (target: Function): void => {
    /** copied, so a later mutation of the literal cannot change what pipeWebSocket reads at boot */
    Reflect.defineMetadata(WEBSOCKET_CONFIGURATION, {...config}, target);
  };
}

/**
 * @since 9.6.0
 * @function
 * @name webSocketConfigurationOf
 *
 * @description
 * The configuration declared by `@WebSocketConfiguration`, if any.
 *
 * @param target the root module class
 * @returns the declared configuration, or `undefined` when the decorator is absent
 */
export function webSocketConfigurationOf(target: Function): ServerConfig | undefined {
  return getMetadata(WEBSOCKET_CONFIGURATION, target) as ServerConfig | undefined;
}

/**
 * @since 9.6.0
 * @function
 * @name mergeWebSocketConfiguration
 *
 * @description
 * Combine the declared configuration with an explicit one.
 *
 * The explicit object wins per key. Both options are scalars, so there is nothing to merge deeper;
 * a key the explicit object does not set keeps the declared value, and one it sets to `undefined`
 * explicitly falls back to the package default in `createSocketHandler`.
 *
 * @param declared configuration from `@WebSocketConfiguration`
 * @param explicit configuration passed to `pipeWebSocket`
 * @returns the effective configuration
 */
export function mergeWebSocketConfiguration(
  declared: ServerConfig | undefined,
  explicit: Partial<ServerConfig> | undefined
): Partial<ServerConfig> {
  if (declared === undefined && explicit === undefined) {
    return {};
  }
  return {...(declared ?? {}), ...(explicit ?? {})};
}
