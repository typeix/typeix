import {createClassDecorator, defineMetadata, getMetadata} from "@typeix/metadata";
import type {StompServerConfig} from "../servers/server";
import {parseBrokerUrl} from "../broker/client";

/**
 * @since 9.2.0
 * @constant
 * @name STOMP_CONFIGURATION
 *
 * @description
 * Metadata key the decorator publishes under.
 *
 * Read with `getMetadata`, which answers `undefined` when the class carries no configuration, rather
 * than `getClassMetadata`, which throws.
 */
export const STOMP_CONFIGURATION = "@typeix:stomp:configuration";

/**
 * Reject a configuration that cannot work, at class definition time.
 *
 * The type system already covers the shape; this catches the values TypeScript cannot see - a
 * heartbeat with three entries, a negative limit, a broker url that `parseBrokerUrl` refuses. A
 * failure here happens at boot, next to the declaration that caused it.
 *
 * @param config the configuration to check
 * @throws Error naming the option that is wrong
 */
function verifyConfiguration(config: StompServerConfig): void {
  const fail = (option: string, problem: string): never => {
    throw new Error(`@StompConfiguration: ${option} ${problem}`);
  };
  if (config.heartbeat !== undefined) {
    const heartbeat = config.heartbeat;
    if (!Array.isArray(heartbeat) || heartbeat.length !== 2) {
      fail("heartbeat", "must be a [send, receive] pair");
    }
    if (heartbeat.some(value => !Number.isFinite(value) || value < 0)) {
      fail("heartbeat", "values must be finite and not negative");
    }
  }
  for (const option of ["maxFrameSize", "maxQueueDepth", "maxInFlight"] as const) {
    const value = config[option];
    if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
      fail(option, `must be a positive integer, received ${value}`);
    }
    continue;
  }
  if (config.queueOverflow !== undefined &&
    config.queueOverflow !== "reject" && config.queueOverflow !== "drop-oldest") {
    fail("queueOverflow", `must be "reject" or "drop-oldest", received "${config.queueOverflow}"`);
  }
  if (config.path !== undefined && !config.path.startsWith("/")) {
    fail("path", `must start with "/", received "${config.path}"`);
  }
  if (config.queuePrefix !== undefined && !config.queuePrefix.startsWith("/")) {
    fail("queuePrefix", `must start with "/", received "${config.queuePrefix}"`);
  }
  if (config.topicPrefix !== undefined && !config.topicPrefix.startsWith("/")) {
    fail("topicPrefix", `must start with "/", received "${config.topicPrefix}"`);
  }
  if (config.relay !== undefined) {
    /** `parseBrokerUrl` already produces the message a user needs */
    parseBrokerUrl(config.relay.url);
  }
}

/**
 * @since 9.2.0
 * @decorator
 * @function
 * @name StompConfiguration
 *
 * @description
 * Declare the STOMP transport configuration on the root module.
 *
 * `pipeStomp(server, Application)` then takes no configuration at all, which keeps the bootstrap
 * free of transport options and puts them next to the rest of the application's declarations —
 * the same shape `@SecurityConfiguration` uses.
 *
 * The decorator belongs on the class passed to **both** `pipeServer` and `pipeStomp`. Applying it to
 * a feature module has no effect, because `pipeStomp` only reads the root module.
 *
 * `pipeStomp(server, Class, config)` still accepts an explicit object. It is merged over the
 * decorator's values and wins on every key it sets, which is what makes a second mount on another
 * path, or a test that needs different limits, possible without touching the class.
 *
 * @param config transport configuration
 * @returns `ClassDecorator`
 * @throws Error at declaration time for a value that cannot work
 *
 * @example
 * \@StompConfiguration({
 *   path: "/ws",
 *   serverHeader: "acme-chat/1.4.0",
 *   heartbeat: [10000, 10000],
 *   maxFrameSize: 512 * 1024,
 *   maxQueueDepth: 5000,
 *   maxInFlight: 50,
 *   queueOverflow: "drop-oldest",
 *   topicPrefix: "/events",
 *   queuePrefix: "/jobs",
 *   socketOptions: {perMessageDeflate: false, maxPayload: 512 * 1024}
 * })
 * \@RootModule({shared_providers: [], controllers: [ChatStompController]})
 * class Application {}
 *
 * const server = createServer();
 * await pipeServer(server, Application);
 * await pipeStomp(server, Application);
 */
export function StompConfiguration(config: StompServerConfig = {}): ClassDecorator {
  if (config === null || typeof config !== "object") {
    throw new Error("@StompConfiguration: configuration must be an object");
  }
  verifyConfiguration(config);
  const decorate = createClassDecorator(StompConfiguration, config);
  return (target: Function): void => {
    decorate(target);
    /** copied, so a later mutation of the literal cannot change what the server reads at boot */
    defineMetadata(STOMP_CONFIGURATION, {...config}, target);
  };
}

/**
 * @since 9.2.0
 * @function
 * @name stompConfigurationOf
 *
 * @description
 * The configuration declared by `@StompConfiguration`, if any.
 *
 * @param target the root module class
 * @returns the declared configuration, or `undefined` when the decorator is absent
 */
export function stompConfigurationOf(target: Function): StompServerConfig | undefined {
  return getMetadata(STOMP_CONFIGURATION, target) as StompServerConfig | undefined;
}

/**
 * @since 9.2.0
 * @function
 * @name mergeStompConfiguration
 *
 * @description
 * Combine the declared configuration with an explicit one.
 *
 * The explicit object wins on every key it sets. `socketOptions` is merged per key rather than
 * replaced, so an argument that only changes `maxPayload` keeps the declared `perMessageDeflate`.
 *
 * @param declared configuration from `@StompConfiguration`
 * @param explicit configuration passed to `pipeStomp`
 * @returns the effective configuration
 */
export function mergeStompConfiguration(
  declared: StompServerConfig | undefined,
  explicit: StompServerConfig | undefined
): StompServerConfig {
  if (declared === undefined && explicit === undefined) {
    return {};
  }
  const base = declared ?? {};
  const override = explicit ?? {};
  const socketOptions = {
    ...(base.socketOptions ?? {}),
    ...(override.socketOptions ?? {})
  };
  const merged: StompServerConfig = {...base, ...override};
  if (Object.keys(socketOptions).length > 0) {
    merged.socketOptions = socketOptions;
  }
  if (base.relay !== undefined || override.relay !== undefined) {
    /** a relay is replaced whole: a url from one and credentials from the other is never right */
    merged.relay = override.relay ?? base.relay;
  }
  return merged;
}
