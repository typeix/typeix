import {Server} from "net";
import {Injector} from "@typeix/di";
import {Module} from "@typeix/modules";
import {
  createRouteDefinition,
  getClassMetadata,
  Logger,
  ModuleInjector,
  registerRouteDescriptors,
  Router,
  SERVER_CONFIG,
  SyncModuleInjector
} from "@typeix/resty";
import {aiConfigurationOf, mergeAIConfiguration} from "../decorators/configuration";
import {scanAIControllers} from "../decorators/controller";
import {AiEngine} from "../engine";
import {
  AiChatOptions,
  AIServerConfig,
  AiToolDefinition
} from "../interfaces";
import {verifyRouteCapabilities, AiRouteCheck} from "../models/capabilities";
import {AiModelRegistry, buildModelRegistry} from "../models/registry";
import {AiUsageTracker} from "../session/usage";
import {scanTools} from "../tools/scanner";
import {getAIRouteDefinitions} from "./document";
import {AIRouteServices, createAIRouteHandler} from "./handler";
import {getAIRoutePath} from "./path";

/**
 * Module injector is stored on the root module class by `@typeix/resty` `pipeServer`.
 */
export const MODULE_INJECTOR = "@typeix:moduleInjector";

/**
 * Root modules `pipeAI` already ran for.
 *
 * A second call would register the same routes a second time, and the router would answer the
 * first match - so it is refused with a warning instead, the way `pipeGraphQL` refuses a second
 * mount on the same path.
 */
const PIPED = new WeakMap<Function, boolean>();

/**
 * Configuration keys the model registry is built from.
 *
 * Setting one of them in the `pipeAI` argument cannot be answered by the graph, which built the
 * registry from `@AIConfiguration`, so `pipeAI` rebuilds it and republishes it on the shared
 * injector. Everything else - `stream`, `limits`, `tools`, `errorMasking` - only needs an engine.
 */
const REGISTRY_KEYS: Array<keyof AIServerConfig> = ["providers", "default", "aliases", "separator", "middleware"];

/**
 * @since 9.6.0
 * @function
 * @name pipeAI
 *
 * @description
 * Serve the AI endpoints of an initialized resty application.
 *
 * Must run after `await pipeServer(server, Application)`; controllers and toolsets are read from
 * the live module injector, so what is served matches what dependency injection provides.
 *
 * The AI services themselves are not built here: `@AIConfiguration` publishes `AiModelRegistry`,
 * `AiUsageTracker`, the tool set and `AiEngine` on the shared injector during the boot phases, so a
 * controller in any module - not only the root one - can inject them. This function reads what was
 * published and only rebuilds a value when the explicit configuration argument makes the published
 * one wrong.
 *
 * Routes are registered through `createRouteDefinition` and `createRouteHandler` - the same path an
 * application controller takes - which is what makes the global interceptor chain, and with it the
 * security guard chain, cover the AI endpoints. A plain handler registered with `router.post`
 * would bypass the pipeline entirely.
 *
 * @param server http/https/http2 server already piped with `pipeServer`
 * @param Class root module
 * @param config overrides merged over `@AIConfiguration`
 * @returns the module injector
 * @throws Error when the application was not piped first, or when `strict` found a diagnostic
 *
 * @example
 * const server = createServer();
 * await pipeServer(server, Application);
 * await pipeAI(server, Application);
 * server.listen(8080);
 */
export async function pipeAI(
  server: Server,
  Class: Function,
  config?: AIServerConfig
): Promise<SyncModuleInjector | ModuleInjector> {
  if (!Reflect.has(Class, MODULE_INJECTOR)) {
    throw new Error("Rest application server must be initialized, please use await pipeServer(server, Application) first");
  }
  const moduleInjector: SyncModuleInjector | ModuleInjector = Reflect.get(Class, MODULE_INJECTOR);
  const injector = moduleInjector.getInjector(Class);
  const router: Router = injector.get(Router);
  const logger: Logger = injector.has(Logger) ? injector.get(Logger) : undefined;
  const effective = mergeAIConfiguration(aiConfigurationOf(Class), config);

  if (PIPED.get(Class) === true) {
    logger?.warn("[resty-ai] the application is already piped, ignoring the second pipeAI call");
    return moduleInjector;
  }
  PIPED.set(Class, true);

  /**
   * The AI services are read from the shared injector, where `@AIConfiguration` published them while
   * the graph was built - `AiModelRegistry` and `AiUsageTracker` before it, `AiEngine` after it.
   * They are never written per module: module injectors are siblings, and publishing on the shared
   * injector is what makes one write reach all of them.
   *
   * They are keyed by their class token, which is the token `@Inject()` takes. The scanned tool set
   * is not among them: it is engine state, reached through `AiEngine.toolSet(scope, only?)`.
   */
  const shared: any = moduleInjector.getSharedInjector();
  let registry: AiModelRegistry = shared.has(AiModelRegistry) ? shared.get(AiModelRegistry) : undefined;
  let usage: AiUsageTracker = shared.has(AiUsageTracker) ? shared.get(AiUsageTracker) : undefined;

  /**
   * An explicit argument that sets a key the registry was built from cannot be answered by the
   * graph, so the registry is rebuilt and republished. `stream`, `limits` or `errorMasking` only
   * need a new engine, which is rebuilt whenever the argument is present.
   */
  const rebuildsRegistry = config !== undefined && REGISTRY_KEYS.some(key => key in config);
  if (registry === undefined || rebuildsRegistry) {
    registry = await buildModelRegistry(effective);
  }
  if (usage === undefined) {
    usage = new AiUsageTracker();
  }
  /**
   * Reusing the published engine matters: an application service that injected `AiEngine` holds that
   * instance, so replacing it without a reason would give two engines with one usage tracker.
   *
   * The scanned tool set is engine state and stays local: it is read to build an engine and reached
   * afterwards through `AiEngine.toolSet(scope, only?)`, never through a published token.
   */
  const tools: Array<AiToolDefinition> = scanTools(moduleInjector);
  const engine = config === undefined && shared.has(AiEngine)
    ? shared.get(AiEngine)
    : new AiEngine(registry, tools, usage, effective);

  if (!shared.has(AiModelRegistry)) {
    shared.set(AiModelRegistry, registry);
  } else if (rebuildsRegistry) {
    shared.override(AiModelRegistry, registry);
  }
  if (!shared.has(AiEngine)) {
    shared.set(AiEngine, engine);
  } else if (config !== undefined) {
    shared.override(AiEngine, engine);
  }
  if (!shared.has(AiUsageTracker)) {
    shared.set(AiUsageTracker, usage);
  }

  const services: AIRouteServices = {
    registry,
    engine,
    usage,
    config: effective,
    logger,
    moduleInjector,
    serverConfig: injector.has(SERVER_CONFIG) ? injector.get(SERVER_CONFIG) : undefined
  };
  const modulePath = getClassMetadata(Module, Class)?.args?.path;
  const checks: Array<AiRouteCheck> = [];
  let routes = 0;

  for (const definition of scanAIControllers(moduleInjector)) {
    for (const method of definition.methods) {
      const options: AiChatOptions = method.record.args ?? {};
      const path = getAIRoutePath(
        modulePath,
        definition.controllerMetadata.path,
        options.path ?? String(method.record.propertyKey)
      );
      const routeDefinition = createRouteDefinition(
        {name: String(method.record.propertyKey), decorator: method.record.decorator as Function},
        definition.provider
      );
      /**
       * The route hangs off the injector of the module that declares the controller, the way
       * `pipeServer` does it, so a controller injects the providers of its own module.
       */
      const routeInjector = moduleInjector.getInjector(definition.module) ?? injector;
      const handler = createAIRouteHandler({definition: routeDefinition, kind: method.kind, options, path}, services);
      router.post(path, handler, routeInjector as Injector);
      routes++;
      checks.push({
        route: `POST ${path}`,
        kind: method.kind,
        model: options.model ?? effective.default,
        tools: options.tools,
        output: options.output !== undefined
      });
      logger?.debug(`[resty-ai] ${method.kind} ${path} on ${definition.controllerClass.name}.${String(method.record.propertyKey)}`);
    }
  }

  const diagnostics = [
    ...checks
      .filter(check => check.model !== undefined && !registry.has(check.model))
      .map(check => ({
        message: `${check.route} targets "${check.model}" which no declared provider serves`,
        level: "error" as const
      })),
    ...verifyRouteCapabilities(checks, model => registry.capabilitiesOf(model), effective.strict === true)
  ];
  for (const diagnostic of diagnostics) {
    if (diagnostic.level === "error") {
      logger?.error(`[resty-ai] ${diagnostic.message}`);
    } else {
      logger?.warn(`[resty-ai] ${diagnostic.message}`);
    }
  }
  if (effective.strict === true && diagnostics.length > 0) {
    throw new Error(
      `@typeix/resty-ai: ${diagnostics.length} boot diagnostic(s) - ${diagnostics.map(item => item.message).join("; ")}`
    );
  }

  /**
   * Publish the same routes as protocol descriptors, so a document builder that reads the shared
   * route registry can include them without the application merging them by hand.
   */
  registerRouteDescriptors(moduleInjector, "ai", getAIRouteDefinitions(moduleInjector, Class));
  logger?.info(`[resty-ai] ${routes} route(s), ${tools.length} tool(s), ${registry.providerNames().length} provider(s)`);
  return moduleInjector;
}
