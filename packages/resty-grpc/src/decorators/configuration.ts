import {getMetadata} from "@typeix/metadata";
import type {GuardOptions} from "../security/guard";
import {DEFAULT_LOADER_OPTIONS, GrpcLoaderOptions} from "../helpers/proto";

/**
 * @since 9.5.0
 * @interface
 * @name GrpcTlsCredentials
 *
 * @description
 * TLS material for the listener.
 */
export interface GrpcTlsCredentials {
  /** `"tls"` */
  mode: "tls";
  /** PEM private key */
  key: Buffer | string;
  /** PEM certificate chain */
  cert: Buffer | string;
  /** client CA, when mutual TLS is required */
  rootCert?: Buffer | string;
  /** require and verify a client certificate */
  checkClientCertificate?: boolean;
}

/**
 * @since 9.5.0
 * @type
 * @name GrpcCredentials
 *
 * @description
 * `insecure` for local development and for a service behind a TLS-terminating proxy; `tls` binds a
 * real TLS listener.
 */
export type GrpcCredentials = {mode: "insecure"} | GrpcTlsCredentials;

/**
 * @since 9.5.0
 * @interface
 * @name GrpcConfig
 *
 * @description
 * What `@GrpcConfiguration` accepts.
 *
 * Every option maps to a `@grpc/grpc-js` `ServerOptions` field or to a decision this package makes;
 * the defaults are the ones a production service should run with, except `credentials`, which cannot
 * default safely.
 */
export interface GrpcConfig {
  /** proto globs, resolved from `process.cwd()` */
  protoPath: string | Array<string>;
  /** proto-loader options, merged over {@link DEFAULT_LOADER_OPTIONS} */
  loader?: GrpcLoaderOptions;
  /** listener security, defaults to `{mode: "insecure"}` */
  credentials?: GrpcCredentials;
  /** largest message accepted, defaults to 4 MiB */
  maxReceiveMessageLength?: number;
  /** largest message sent, defaults to 4 MiB */
  maxSendMessageLength?: number;
  /** concurrent calls allowed on one connection */
  maxConcurrentCallsPerConnection?: number;
  /** keepalive offered to clients */
  keepalive?: {timeMs?: number; timeoutMs?: number; permitWithoutCalls?: boolean};
  /** serve `grpc.health.v1.Health`, defaults to `true` */
  health?: boolean;
  /** serve server reflection, defaults to `false`; needs `@grpc/reflection` */
  reflection?: boolean;
  /**
   * What an unexpected throw reveals.
   *
   * `"status"` (default) replaces the message; `"message"` keeps it; `"full"` keeps it and adds the
   * stack as details. A `GrpcError` always passes through unchanged.
   */
  errorMasking?: "status" | "message" | "full";
  /** allow a service whose rpcs are not all implemented, defaults to `false` */
  partialServices?: boolean;
  /** let the descriptor decide the rpc shape instead of the decorators, defaults to `false` */
  inferMethods?: boolean;
  /**
   * Apply the `@SecurityConfiguration` rules of the root module to this port, defaults to `true`.
   *
   * One application graph means one policy: a rule added for REST also protects the rpcs, which is
   * what `securityBridge` builds. `false` leaves the port to the controllers. An object passes
   * credential overrides - `tokenHeader`, `tokenPrefix`, `authenticator` - to the bridge.
   *
   * Only the rules and the credential source carry over. `cors`, `csrf`, `challengeMessage` and
   * `guestFactory` are HTTP only and are not applied.
   */
  security?: boolean | GuardOptions;
}

/**
 * Metadata key the configuration is published under.
 */
export const GRPC_CONFIGURATION = "@typeix:grpc:configuration";

/**
 * @since 9.5.0
 * @decorator
 * @function
 * @name GrpcConfiguration
 *
 * @description
 * Declare the gRPC transport configuration on the root module.
 *
 * `pipeGrpc(server, Application)` then takes no configuration, matching `@SwaggerConfiguration`,
 * `@GraphQLConfiguration` and `@StompConfiguration`. Values are validated at class definition, so a
 * bad `protoPath`, a TLS mode without key material or an unknown masking mode fails at boot with the
 * option named.
 *
 * @param config transport configuration
 * @returns `ClassDecorator`
 * @throws Error for a value that cannot work
 *
 * @example
 * \@GrpcConfiguration({protoPath: ["proto/*.proto"], health: true, reflection: true})
 * \@RootModule({shared_providers: [], controllers: [GreeterController]})
 * class Application {}
 */
export function GrpcConfiguration(config: GrpcConfig): ClassDecorator {
  if (config === null || typeof config !== "object") {
    throw new Error("@GrpcConfiguration: configuration must be an object");
  }
  verifyConfiguration(config);
  return (target: Function): void => {
    Reflect.defineMetadata(GRPC_CONFIGURATION, {...config}, target);
  };
}

/**
 * Reject a configuration that cannot work, at class definition.
 * @param config the configuration
 * @throws Error naming the option
 */
function verifyConfiguration(config: GrpcConfig): void {
  const fail = (option: string, problem: string): never => {
    throw new Error(`@GrpcConfiguration: ${option} ${problem}`);
  };
  const paths = Array.isArray(config.protoPath) ? config.protoPath : [config.protoPath];
  if (config.protoPath === undefined || paths.length === 0 || paths.some(item => typeof item !== "string" || item === "")) {
    fail("protoPath", "is required, e.g. [\"proto/*.proto\"]");
  }
  for (const option of ["maxReceiveMessageLength", "maxSendMessageLength", "maxConcurrentCallsPerConnection"] as const) {
    const value = config[option];
    if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
      fail(option, `must be a positive integer, received ${value}`);
    }
  }
  if (config.errorMasking !== undefined &&
    config.errorMasking !== "status" && config.errorMasking !== "message" && config.errorMasking !== "full") {
    fail("errorMasking", `must be "status", "message" or "full", received "${config.errorMasking}"`);
  }
  if (config.credentials !== undefined && config.credentials.mode !== "insecure" && config.credentials.mode !== "tls") {
    fail("credentials.mode", `must be "insecure" or "tls", received "${(config.credentials as any).mode}"`);
  }
  if (config.credentials?.mode === "tls") {
    const tls = config.credentials;
    if (tls.key === undefined || tls.cert === undefined) {
      fail("credentials", "mode \"tls\" needs key and cert");
    }
  }
  if (config.security !== undefined && typeof config.security !== "boolean" &&
    (config.security === null || typeof config.security !== "object")) {
    fail("security", `must be a boolean or an options object, received ${JSON.stringify(config.security)}`);
  }
}

/**
 * @since 9.5.0
 * @function
 * @name grpcConfigurationOf
 *
 * @description
 * The configuration declared by `@GrpcConfiguration`, if any.
 *
 * @param target the root module class
 */
export function grpcConfigurationOf(target: Function): GrpcConfig | undefined {
  return getMetadata(GRPC_CONFIGURATION, target) as GrpcConfig | undefined;
}

/**
 * @since 9.5.0
 * @function
 * @name mergeGrpcConfiguration
 *
 * @description
 * Combine the declared configuration with an explicit one.
 *
 * The explicit object wins per key. `loader` merges over the documented defaults **and** over the
 * declared values, so an argument that sets only `keepCase` keeps the rest. `credentials` is
 * replaced whole: a key from one and a cert from the other is never what anyone means.
 *
 * @param declared configuration from `@GrpcConfiguration`
 * @param explicit configuration passed to `pipeGrpc`
 */
export function mergeGrpcConfiguration(
  declared: GrpcConfig | undefined,
  explicit: Partial<GrpcConfig> | undefined
): Partial<GrpcConfig> {
  const base = declared ?? explicit;
  if (base === undefined) {
    return {};
  }
  const other = declared === undefined ? undefined : explicit;
  return {
    ...base,
    ...(other ?? {}),
    loader: {...DEFAULT_LOADER_OPTIONS, ...(base.loader ?? {}), ...(other?.loader ?? {})},
    credentials: other?.credentials ?? base.credentials
  };
}
