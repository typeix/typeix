import {Server} from "net";
import {Injector} from "@typeix/di";
import {Module} from "@typeix/modules";
import {
  createRouteDefinition,
  getClassMetadata,
  Logger,
  ModuleInjector,
  Router,
  SERVER_CONFIG,
  SyncModuleInjector
} from "@typeix/resty";
import {aiConfigurationOf, mergeAIConfiguration} from "../decorators/configuration";
import {scanAIControllers} from "../decorators/controller";
import {AiEngine} from "../engine";
import {
  AI_ENGINE,
  AI_MODEL_REGISTRY,
  AI_TOOLS,
  AI_USAGE,
  AiChatOptions,
  AIServerConfig
} from "../interfaces";
import {verifyRouteCapabilities, AiRouteCheck} from "../models/capabilities";
import {AiModelRegistry, buildModelRegistry} from "../models/registry";
import {AiToolScope} from "../session/scope";
import {AiUsageTracker} from "../session/usage";
import {scanTools} from "../tools/scanner";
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

  const registry = await buildModelRegistry(effective);
  const tools = scanTools(moduleInjector);
  const usage = new AiUsageTracker();
  const engine = new AiEngine(registry, tools, usage, effective);

  /**
   * Published on every module injector, not only the root one.
   *
   * `ModuleInjector` parents every module injector to the *shared* injector, so the modules are
   * siblings: a controller declared in a feature module cannot see a value published on the root.
   * The class token is published next to the string token because both spellings are used in the
   * rest of the framework.
   */
  const targets = [injector];
  for (const moduleClass of moduleInjector.getAllMetadata().keys()) {
    const candidate = moduleInjector.getInjector(moduleClass);
    if (candidate !== undefined && !targets.includes(candidate)) {
      targets.push(candidate);
    }
  }
  for (const target of targets) {
    target.set(AI_MODEL_REGISTRY, registry);
    target.set(AiModelRegistry, registry);
    target.set(AI_ENGINE, engine);
    target.set(AiEngine, engine);
    target.set(AI_USAGE, usage);
    target.set(AiUsageTracker, usage);
    target.set(AI_TOOLS, tools);
  }

  const services: AIRouteServices = {
    registry,
    engine,
    tools,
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
        {name: String(method.record.propertyKey), decorator: method.record.decorator},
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

  logger?.info(`[resty-ai] ${routes} route(s), ${tools.length} tool(s), ${registry.providerNames().length} provider(s)`);
  return moduleInjector;
}

/**
 * The scope a tool instance is built from, exposed for a custom handler.
 *
 * @param moduleInjector the module injector of the application
 * @param request the incoming request
 * @param response the outgoing response
 */
export function createToolScope(moduleInjector: any, request: any, response: any): AiToolScope {
  return new AiToolScope(moduleInjector, request, response);
}
