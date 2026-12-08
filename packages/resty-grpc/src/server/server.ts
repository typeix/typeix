import {status, Server, ServerCredentials} from "@grpc/grpc-js";
import {Logger} from "@typeix/logger";
import {createModuleInjector} from "@typeix/resty";
import {GrpcConfig, GrpcCredentials, grpcConfigurationOf, mergeGrpcConfiguration} from "../decorators/configuration";
import {getGrpcDefinitions, validateDefinitions} from "../helpers/discovery";
import {LoadedProtos, loadProtos} from "../helpers/proto";
import {buildServiceImplementation} from "../helpers/binding";
import {GrpcInterceptor} from "../interceptors/chain";
import {securityBridge} from "../security/bridge";
import type {GuardOptions} from "../security/guard";
import {HealthHandle, registerHealth} from "./health";

/**
 * @since 9.5.0
 * @interface
 * @name PipeGrpcResult
 *
 * @description
 * What `pipeGrpc` returns.
 */
export interface PipeGrpcResult {
  /** the module injector the gRPC handlers resolve from */
  moduleInjector: any;
  /** the port the listener bound to; `0` was requested, so the OS chose it */
  port: number;
  /** the port that was requested; `0` means "any" */
  requestedPort: number;
  /** the loaded protos, for reflection and diagnostics */
  protos: LoadedProtos;
  /**
   * the health handle, when `health` is enabled.
   *
   * `setStatus("NOT_SERVING")` before a drain is what tells a probe to stop sending traffic.
   */
  health?: HealthHandle;
}

/**
 * @since 9.5.0
 * @interface
 * @name PipeGrpcConfig
 *
 * @description
 * What `pipeGrpc` accepts on top of {@link GrpcConfig}: the listener address.
 *
 * The address belongs to the pipe rather than to the application, because the same application can
 * be mounted twice on two ports.
 */
export interface PipeGrpcConfig extends Partial<GrpcConfig> {
  /** address to bind, defaults to `0.0.0.0` */
  host?: string;
  /** port to bind, defaults to `0`, which lets the OS choose */
  port?: number;
  /**
   * Interceptors applied to every rpc, before any controller's own.
   *
   * The same order resty uses for an http request: application wide, then controller, then method.
   */
  interceptors?: Array<GrpcInterceptor>;
}

/**
 * @since 9.5.0
 * @function
 * @name pipeGrpc
 *
 * @description
 * Mount every `@GrpcController` of an application on a gRPC server.
 *
 * Called after `pipeServer(server, Application)` when the process also serves HTTP, or on its own
 * for a gRPC-only service — `pipeServer` is not required, because `createModuleInjector` builds the
 * application graph either way.
 *
 * Order matters and is deliberate: the protos are loaded, the controllers are discovered, and every
 * rpc is validated **before** `bindAsync` runs. A wrong service name, an unknown rpc or a shape that
 * disagrees with the proto fails here, with the server never listening, instead of surfacing as an
 * `UNIMPLEMENTED` a client has to discover.
 *
 * @param server a `@grpc/grpc-js` `Server`
 * @param Class the root module class
 * @param config listener and transport options; wins over `@GrpcConfiguration` per key
 * @returns the injector, the bound port and the loaded protos
 * @throws Error on an unusable configuration, a proto that cannot load, or an invalid controller
 * @throws Error when `@GrpcConfiguration` is missing and no `protoPath` is given
 *
 * @example
 * const server = new Server();
 * const {port} = await pipeGrpc(server, Application);
 * console.log(`gRPC listening on ${port}`);
 */
export async function pipeGrpc(
  server: Server,
  Class: Function,
  config?: PipeGrpcConfig
): Promise<PipeGrpcResult> {
  const declared = grpcConfigurationOf(Class);
  const effective = mergeGrpcConfiguration(declared as GrpcConfig, config) as GrpcConfig;
  if (effective.protoPath === undefined) {
    throw new Error(
      "@GrpcConfiguration: protoPath is required - declare it on the root module, or pass it to pipeGrpc"
    );
  }
  let health: HealthHandle | undefined;
  const {moduleInjector} = await createModuleInjector(Class);
  const injector = moduleInjector.getInjector(Class);
  const logger: Logger | undefined = injector.has(Logger) ? injector.get(Logger) : undefined;

  const protos = loadProtos(effective.protoPath, effective.loader);
  const {definitions} = getGrpcDefinitions(moduleInjector);
  validateDefinitions(definitions, protos.services, effective);

  verifyServerOptions(server, effective);
  /**
   * The security interceptor is outermost, matching `createModuleInjector`, which puts the
   * interceptors its decorators built - the security chain among them - first.
   */
  const interceptors: Array<GrpcInterceptor> = [];
  const securityInterceptor = securityInterceptorOf(Class, injector, effective.security);
  if (securityInterceptor !== undefined) {
    interceptors.push(securityInterceptor);
  }
  interceptors.push(...(config?.interceptors ?? []));
  if (effective.health === true) {
    /** a `NOT_SERVING` answer is what stops a rolling deploy from sending traffic here */
    health = registerHealth(server);
  }
  if (effective.reflection === true) {
    registerReflection(server, protos);
  }
  for (const definition of definitions) {
    const implementation = buildServiceImplementation(definition, {
      moduleInjector,
      errorMasking: effective.errorMasking,
      logger,
      interceptors
    });
    if (logger?.isLevelEnabled("debug") === true) {
      logger.debug(`gRPC.add ${definition.service} from ${(definition.provider.provide as any)?.name}`);
    }
    /**
     * The definition entry itself is what `addService` wants; it carries the rpc descriptors. The
     * service was already resolved and checked by `validateDefinitions`, which threw when it was
     * missing, so no lookup guard is needed here.
     */
    server.addService(protos.definition[definition.service] as any, implementation);
  }

  const requestedPort = config?.port ?? 0;
  const host = config?.host ?? "0.0.0.0";
  const bound = await bind(server, host, requestedPort, credentialsOf(effective.credentials));
  return {moduleInjector, port: bound, requestedPort, protos, health};
}

/**
 * @since 9.5.0
 * @function
 * @name shutdownGrpc
 *
 * @description
 * Stop accepting calls, let the in-flight ones finish, then force.
 *
 * A deploy that kills a server outright drops every call in progress; `tryShutdown` is the grpc-js
 * path for draining, and the timeout is what guarantees the process eventually exits.
 *
 * @param server the server to drain
 * @param options drain timeout in milliseconds, defaults to 10 000
 */
export async function shutdownGrpc(server: Server, options: {timeoutMs?: number} = {}): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  await new Promise<void>(resolve => {
    let settled = false;
    const finish = (): void => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    const timer = setTimeout(() => {
      server.forceShutdown();
      finish();
    }, timeoutMs);
    timer.unref?.();
    server.tryShutdown(() => {
      clearTimeout(timer);
      finish();
    });
  });
}

/**
 * @since 9.5.0
 * @function
 * @name serverOptions
 *
 * @description
 * The `@grpc/grpc-js` channel options a configuration implies.
 *
 * They have to reach the **`Server` constructor**: `grpc-js` reads them when it is created, and
 * `Server` has no `setOptions`. `pipeGrpc` therefore cannot apply them to a server the caller built,
 * and a value that cannot take effect is reported instead of ignored — silently dropping
 * `maxReceiveMessageLength` would leave a service believing it has a limit it does not have.
 *
 * ```ts
 * const server = new Server(serverOptions(config));
 * await pipeGrpc(server, Application);
 * ```
 *
 * @param config the effective configuration
 * @returns the options object, empty when nothing is configured
 */
export function serverOptions(config: Partial<GrpcConfig>): Record<string, number> {
  const options: Record<string, number> = {};
  if (config.maxReceiveMessageLength !== undefined) {
    options["grpc.max_receive_message_length"] = config.maxReceiveMessageLength;
  }
  if (config.maxSendMessageLength !== undefined) {
    options["grpc.max_send_message_length"] = config.maxSendMessageLength;
  }
  if (config.maxConcurrentCallsPerConnection !== undefined) {
    options["grpc.max_concurrent_streams"] = config.maxConcurrentCallsPerConnection;
  }
  if (config.keepalive?.timeMs !== undefined) {
    options["grpc.keepalive_time_ms"] = config.keepalive.timeMs;
  }
  if (config.keepalive?.timeoutMs !== undefined) {
    options["grpc.keepalive_timeout_ms"] = config.keepalive.timeoutMs;
  }
  if (config.keepalive?.permitWithoutCalls !== undefined) {
    options["grpc.keepalive_permit_without_calls"] = config.keepalive.permitWithoutCalls ? 1 : 0;
  }
  return options;
}

/**
 * Serve server reflection, so `grpcurl` works without stubs.
 *
 * `@grpc/reflection` is an optional dependency: an application that does not use it should not
 * install it, and an application that asks for it without the package gets a sentence rather than a
 * module-not-found stack.
 *
 * @param server the grpc-js server
 * @param protos the loaded protos
 * @throws Error naming the package when it is missing
 */
function registerReflection(server: Server, protos: LoadedProtos): void {
  let reflection: any;
  try {
    reflection = require("@grpc/reflection");
  } catch {
    throw new Error(
      "@GrpcConfiguration: reflection needs @grpc/reflection, install it or set reflection: false"
    );
  }
  new reflection.ReflectionService(protos.definition).addToServer(server);
}

/**
 * The options a `Server` was constructed with.
 *
 * grpc-js keeps them on `Server#options`, a field its typings mark private, so this reads it
 * through a cast. Requiring `grpcServer()` instead would reject a server that genuinely has the
 * options applied — and the error would then be recommending the one construction that fails.
 *
 * @param server the caller's server
 */
function appliedOptionsOf(server: Server): Record<string, any> {
  return (server as any).options ?? {};
}

/**
 * Refuse transport options that cannot reach the server.
 * @param server the caller's server
 * @param config the effective configuration
 * @throws Error naming the option and the fix
 */
function verifyServerOptions(server: Server, config: GrpcConfig): void {
  const options = serverOptions(config);
  if (Object.keys(options).length === 0) {
    return;
  }
  const applied = appliedOptionsOf(server);
  const missing = Object.keys(options).filter(key => applied[key] !== options[key]);
  if (missing.length > 0) {
    throw new Error(
      `@GrpcConfiguration: ${missing.join(", ")} must be passed to the Server constructor, ` +
      "e.g. grpcServer(config) or new Server(serverOptions(config)) - grpc-js reads them once, at construction"
    );
  }
}

/**
 * @since 9.5.0
 * @function
 * @name grpcServer
 *
 * @description
 * Create a `Server` with the options a configuration implies.
 *
 * The only way to have `maxReceiveMessageLength` and the keepalive settings take effect, since
 * `grpc-js` reads them at construction.
 *
 * @param config the effective configuration
 */
export function grpcServer(config: Partial<GrpcConfig> = {}): Server {
  return new Server(serverOptions(config));
}

/**
 * Build the security interceptor a configuration asks for.
 *
 * `undefined` means "no rules to apply", which is what an application without
 * `@SecurityConfiguration` looks like — not an error.
 *
 * @param Class the root module
 * @param injector the module injector, which holds the authenticator
 * @param setting the `security` option
 */
function securityInterceptorOf(
  Class: Function,
  injector: any,
  setting: boolean | GuardOptions | undefined
): GrpcInterceptor | undefined {
  if (setting === false) {
    return undefined;
  }
  return securityBridge(Class, injector, typeof setting === "object" ? setting : {});
}

/**
 * Build the credentials the listener binds with.
 * @param credentials the configured credentials
 */
function credentialsOf(credentials?: GrpcCredentials): ServerCredentials {
  if (credentials === undefined || credentials.mode !== "tls") {
    return ServerCredentials.createInsecure();
  }
  return ServerCredentials.createSsl(
    toBuffer(credentials.rootCert),
    [{
      private_key: toBuffer(credentials.key) as Buffer,
      cert_chain: toBuffer(credentials.cert) as Buffer
    }],
    credentials.checkClientCertificate === true
  );
}

/**
 * Normalize PEM material to a Buffer.
 * @param value a Buffer, a PEM string, or nothing
 */
function toBuffer(value?: Buffer | string): Buffer | null {
  if (value === undefined) {
    return null;
  }
  return Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");
}

/**
 * Bind the server and resolve with the port.
 * @param server the server
 * @param host the address
 * @param port the port, `0` for any
 * @param credentials the listener credentials
 */
function bind(server: Server, host: string, port: number, credentials: ServerCredentials): Promise<number> {
  return new Promise((resolve, reject) => {
    server.bindAsync(`${host}:${port}`, credentials, (error, bound) => {
      if (error !== null) {
        reject(error);
        return;
      }
      resolve(bound);
    });
  });
}

export {status};
