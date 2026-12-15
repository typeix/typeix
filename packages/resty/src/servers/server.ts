import {ModuleInjector, Module, SyncModuleInjector} from "@typeix/modules";
import {isArray} from "@typeix/utils";
import {Router} from "@typeix/router";
import {getClassMetadata, getMetadata} from "@typeix/metadata";
import {Logger, verifyLoggerInProviders} from "@typeix/logger";
import {RootModuleMetadata} from "../decorators";
import {OnError} from "../decorators";
import {RequestInterceptorConstructor} from "../interfaces";
import {Server} from "net";
import {IProvider, verifyProvider, verifyProviders} from "@typeix/di";
import {getRouteDefinitions, getRoutePath, createRouteHandler} from "../helpers";
import {ROUTE_REGISTRY, RouteRegistry} from "../routes/registry";
import {registerTelemetryGlobalMiddleware} from "./telemetry-middleware";

/**
 * Provider token holding the {@link ServerConfig} of a running application.
 *
 * Extension packages read it to reuse the very same configuration, so a global interceptor
 * list covers the routes they register as well as application controllers.
 *
 * @since 9.0.0
 */
export const SERVER_CONFIG = "@typeix:serverConfig";

export interface ServerConfig {
  mockProviders?: Array<IProvider>;
  isMockServer?: boolean;
  useSyncInjector?: boolean;
  /**
   * Interceptors applied to every route of the application, before any controller or method
   * interceptor.
   */
  interceptors?: Array<RequestInterceptorConstructor | IProvider>;
}

/**
 * Metadata key under which an extension package declares root level interceptors.
 *
 * `pipeServer(server, Application)` has no configuration argument, so a package that owns an
 * application wide interceptor - a security chain for instance - publishes it by writing a
 * `{interceptors: Array<RequestInterceptorConstructor>}` value here on the root module class.
 *
 * @since 9.1.0
 */
export const APPLICATION_INTERCEPTORS = "@typeix:applicationInterceptors";

/**
 * Metadata key under which an extension package declares interceptor *factories*.
 *
 * A factory receives the root module injector, so it can resolve providers - an authenticator built
 * by the injector, for instance - and return a ready interceptor. The returned object is used as a
 * value provider, which keeps the `invoke` method resty calls on an interceptor.
 *
 * @since 9.1.0
 * @deprecated since 9.7.0 - declare an `after-graph` bootstrap contributor with
 * `addBootstrapContributors` from `@typeix/modules` and return the interceptor in
 * `{interceptors: [...]}`. The key is still honored so an existing package keeps working.
 */
export const APPLICATION_INTERCEPTOR_FACTORIES = "@typeix:applicationInterceptorFactories";

/**
 * Read interceptor factories declared on a root module
 * @param Class root module class
 */
export function getServerInterceptorFactories(Class: Function): Array<(injector: any) => any> {
  const declared = getMetadata(APPLICATION_INTERCEPTOR_FACTORIES, Class);
  return Array.isArray(declared) ? declared.slice() : [];
}

/**
 * Read interceptors declared on a root module by decorators
 * @param Class root module class
 */
export function getServerInterceptors(Class: Function): Array<RequestInterceptorConstructor | IProvider> {
  /**
   * A direct read, not a scan of `getAllMetadataForTarget`: for a `@typeix:` prefixed key that
   * scan returns the stored payload itself, which carries no `metadataKey` to filter on.
   */
  const declared = getMetadata(APPLICATION_INTERCEPTORS, Class)?.interceptors;
  return Array.isArray(declared) ? declared.slice() : [];
}

/**
 * @since 9.5.0
 * @function
 * @name createModuleInjector
 *
 * @description
 * Build the module injector of a root module and publish everything a transport needs.
 *
 * Doing this in one place is what lets a transport run **without** an http server: `pipeServer`
 * calls it before attaching routes, and a package that serves another protocol - gRPC over its own
 * listener, for instance - calls it directly instead of standing up a dummy http server just to get
 * an injector.
 *
 * Publishes, in this order:
 *
 * - `Router` and `Logger` in `shared_providers`, which every transport relies on
 * - the effective `ServerConfig` under {@link SERVER_CONFIG}, including interceptors declared by
 *   decorators, the ones their factories built, and the ones a bootstrap contributor published
 * - the module injector on the class under `@typeix:moduleInjector`
 *
 * When the class already carries an injector it is reused, so a second transport never builds a
 * second application graph.
 *
 * @param Class root module class
 * @param config server configuration
 * @returns the module injector and the effective configuration
 * @throws Error when the class is not a `@RootModule`
 */
export async function createModuleInjector(
  Class: Function,
  config?: ServerConfig
): Promise<{moduleInjector: SyncModuleInjector | ModuleInjector; config: ServerConfig}> {
  const metadata: RootModuleMetadata = getClassMetadata(Module, Class)?.args;
  if (!isArray(metadata.shared_providers)) {
    throw new Error("Server must be initialized on @RootModule");
  }
  if (!verifyProviders(metadata.shared_providers).find(item => item.provide === Router)) {
    metadata.shared_providers.push(verifyProvider(Router));
  }
  verifyLoggerInProviders(metadata.shared_providers);
  const MODULE_INJECTOR = "@typeix:moduleInjector";
  const sharedProviders = verifyProviders(metadata.shared_providers);
  /**
   * The whole server configuration is handed to the graph as an opaque bootstrap option, so a
   * package that contributes providers can read it - and `useSyncInjector` decides which injector
   * builds the graph, exactly as before.
   */
  const options = {config: config ?? {}};
  const moduleInjector = Reflect.has(Class, MODULE_INJECTOR) ? Reflect.get(Class, MODULE_INJECTOR) : config?.useSyncInjector ?
    ModuleInjector.Sync.createAndResolve(Class, sharedProviders, [], options) :
    await ModuleInjector.createAndResolve(Class, sharedProviders, [], options);
  const injector = moduleInjector.getInjector(Class);
  /**
   * Shared protocol route registry. Published once per graph, next to `Router` and `Logger`, so
   * every pipe of the same application registers its descriptors on the same instance.
   */
  const sharedInjector: any = moduleInjector.getSharedInjector();
  if (sharedInjector !== undefined && sharedInjector !== null && !sharedInjector.has(ROUTE_REGISTRY)) {
    sharedInjector.set(ROUTE_REGISTRY, new RouteRegistry());
  }
  /**
   * Bootstrap contributors run while the graph is being built, so by the time this line is reached
   * an `after-graph` contributor has already published - that is what a package uses to install an
   * application wide interceptor without a metadata key of its own.
   */
  const contributedInterceptors = moduleInjector.getBootstrapContributions().interceptors;
  /**
   * Factories run here, once, with the module injector available, so an extension can resolve its
   * own providers when building an interceptor. Kept for packages written before bootstrap
   * contributors existed.
   */
  const builtInterceptors = getServerInterceptorFactories(Class)
    .map(factory => {
      const instance = factory(injector);
      /**
       * A built interceptor is an instance, so it has to be published as a value provider: resty
       * later instantiates whatever is in the list, and an instance has no constructor to call.
       */
      return {provide: instance.constructor, useValue: instance};
    });
  const effectiveConfig: ServerConfig = {
    ...(config ?? {}),
    interceptors: [
      ...contributedInterceptors,
      ...builtInterceptors,
      ...getServerInterceptors(Class),
      ...(config?.interceptors ?? [])
    ]
  };
  if (!injector.has(SERVER_CONFIG)) {
    injector.set(SERVER_CONFIG, effectiveConfig);
  }
  if (!Reflect.has(Class, MODULE_INJECTOR)) {
    Reflect.set(Class, MODULE_INJECTOR, moduleInjector);
    Object.seal(Class);
  }
  return {moduleInjector, config: effectiveConfig};
}

/**
 * @since 1.0.0
 * @function
 * @name pipeServer
 * @param {Server} server Server
 * @param {Function} Class module
 * @param {ServerConfig} config
 * @returns {ModuleInjector}
 *
 * @description
 * Use httpServer function to httpServer an Module.
 */
export async function pipeServer(server: Server, Class: Function, config?: ServerConfig): Promise<SyncModuleInjector | ModuleInjector> {
  const {moduleInjector, config: effectiveConfig} = await createModuleInjector(Class, config);
  const routeDefinitions = getRouteDefinitions(moduleInjector);
  const injector = moduleInjector.getInjector(Class);
  const router = injector.get(Router);
  const logger = injector.get(Logger);
  /**
   * Internal telemetry global middleware runs before routing, so unmatched routes and preflights
   * are covered by the server span too. It is not exposed as a public API.
   */
  registerTelemetryGlobalMiddleware(router, moduleInjector);
  /**
   * Per route logging dominated boot time at info level and flooded the log with one line per
   * route. The level is checked once instead of per route, the message is not built when off.
   */
  const logRoutes = logger.isLevelEnabled("info");
  for (const def of routeDefinitions) {
    const routeInjector = def.module === undefined ?
      injector :
      moduleInjector.getInjector(def.module.provider);
    const path = getRoutePath(def, def.module?.metadata?.path);
    const method = def.method.decorator === OnError ? Router.ERROR : String(def.method.decorator?.name ?? "");
    if (logRoutes) {
      logger.debug(`Router.add ${path} for controller ${def.controller.provider.provide.name} on method ${method}`);
    }
    Reflect.get(
      router,
      method === Router.ERROR ? "onError" : method.toLowerCase()
    ).apply(router, [path, createRouteHandler(def, effectiveConfig), routeInjector]);
  }
  router.pipe(server);
  return moduleInjector;
}


