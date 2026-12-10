import {getMetadata} from "@typeix/metadata";
import type {ServerConfig} from "../servers/server";

/**
 * @since 9.6.0
 * @constant
 * @name SOCKETIO_CONFIGURATION
 *
 * @description
 * Metadata key the decorator publishes under.
 *
 * Read with `getMetadata`, which answers `undefined` when the class carries no configuration, rather
 * than `getClassMetadata`, which throws.
 */
export const SOCKETIO_CONFIGURATION = "@typeix:socketio:configuration";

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
    throw new Error(`@SocketIOConfiguration: ${option} ${problem}`);
  };
  if (config.hartBeatTimeout !== undefined &&
    (!Number.isInteger(config.hartBeatTimeout) || config.hartBeatTimeout <= 0)) {
    fail("hartBeatTimeout", `must be a positive integer in milliseconds, received ${config.hartBeatTimeout}`);
  }
  if (config.useSyncInjector !== undefined && typeof config.useSyncInjector !== "boolean") {
    fail("useSyncInjector", `must be a boolean, received ${JSON.stringify(config.useSyncInjector)}`);
  }
  if (config.socketOptions !== undefined) {
    if (config.socketOptions === null || typeof config.socketOptions !== "object" || Array.isArray(config.socketOptions)) {
      fail("socketOptions", `must be a socket.io server options object, received ${JSON.stringify(config.socketOptions)}`);
    }
  }
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name SocketIOConfiguration
 *
 * @description
 * Declare the socket.io transport configuration on the root module.
 *
 * `pipeWebSocket(server, Application)` then takes no configuration at all, which keeps the bootstrap
 * free of transport options and puts them next to the rest of the application's declarations - the
 * same shape `@GraphQLConfiguration`, `@StompConfiguration` and `@GrpcConfiguration` use.
 *
 * The decorator belongs on the class passed to **both** `pipeServer` and `pipeWebSocket`. Applying
 * it to a feature module has no effect, because `pipeWebSocket` only reads the root module.
 *
 * `pipeWebSocket(server, Class, config)` still accepts an explicit object. It is merged over the
 * decorator's values, `socketOptions` one key at a time.
 *
 * Per controller `socketOptions` on `@SocketIOController` still win over both, which is the
 * narrowest declaration and stays that way.
 *
 * The name differs from `@WebSocketConfiguration` in `@typeix/resty-ws` on purpose: both packages
 * export a `pipeWebSocket`, and the two configurations are not interchangeable.
 *
 * @param config transport configuration
 * @returns `ClassDecorator`
 * @throws Error at declaration time for a value that cannot work
 *
 * @example
 * \@SocketIOConfiguration({
 *   hartBeatTimeout: 15000,
 *   socketOptions: {cors: {origin: "*"}, pingInterval: 10000}
 * })
 * \@RootModule({shared_providers: [], controllers: [ChatController]})
 * class Application {}
 *
 * const server = createServer();
 * await pipeServer(server, Application);
 * await pipeWebSocket(server, Application);
 * server.listen(8080);
 */
export function SocketIOConfiguration(config: ServerConfig = {}): ClassDecorator {
  if (config === null || typeof config !== "object") {
    throw new Error("@SocketIOConfiguration: configuration must be an object");
  }
  verifyConfiguration(config);
  return (target: Function): void => {
    /**
     * A shallow copy with `socketOptions` copied one level deeper, so a later mutation of the
     * literal cannot change what pipeWebSocket reads at boot.
     */
    Reflect.defineMetadata(
      SOCKETIO_CONFIGURATION,
      {
        ...config,
        socketOptions: config.socketOptions === undefined ? undefined : {...config.socketOptions}
      },
      target
    );
  };
}

/**
 * @since 9.6.0
 * @function
 * @name socketIOConfigurationOf
 *
 * @description
 * The configuration declared by `@SocketIOConfiguration`, if any.
 *
 * @param target the root module class
 * @returns the declared configuration, or `undefined` when the decorator is absent
 */
export function socketIOConfigurationOf(target: Function): ServerConfig | undefined {
  return getMetadata(SOCKETIO_CONFIGURATION, target) as ServerConfig | undefined;
}

/**
 * @since 9.6.0
 * @function
 * @name mergeSocketIOConfiguration
 *
 * @description
 * Combine the declared configuration with an explicit one.
 *
 * The explicit object wins per key. `socketOptions` is a keyed map, so it merges one level deeper:
 * an argument that only sets `cors` keeps the declared `pingInterval`. Replacing it whole would make
 * a second mount silently lose the transport settings the root module declared.
 *
 * @param declared configuration from `@SocketIOConfiguration`
 * @param explicit configuration passed to `pipeWebSocket`
 * @returns the effective configuration
 */
export function mergeSocketIOConfiguration(
  declared: ServerConfig | undefined,
  explicit: Partial<ServerConfig> | undefined
): Partial<ServerConfig> {
  if (declared === undefined && explicit === undefined) {
    return {};
  }
  const base = {...(declared ?? {})};
  const other = explicit ?? {};
  const merged: Partial<ServerConfig> = {...base, ...other};
  if (base.socketOptions !== undefined || other.socketOptions !== undefined) {
    merged.socketOptions = {...(base.socketOptions ?? {}), ...(other.socketOptions ?? {})};
  }
  return merged;
}
