import {verifyProviders} from "@typeix/di";
import {getClassMetadata, IMetadata} from "@typeix/metadata";
import {Module} from "@typeix/modules";
import {POST, RouteDescriptor} from "@typeix/resty";
import {isDefined} from "@typeix/utils";
import {scanAIControllers} from "../decorators/controller";
import {getAIRoutePath} from "./path";

/**
 * @since 9.7.0
 * @interface
 * @name AIRouteDefinition
 *
 * @description
 * One AI route in the shape `SwaggerModule.createDocumentFromDefinitions` accepts.
 *
 * `@typeix/resty-swagger` calls this shape `RouteLike` and exports it, but a dependency on that
 * package would make documentation a requirement of every AI application, so the shape is declared
 * here structurally instead. TypeScript checks the assignment at the call site, which is where a
 * mismatch would show up.
 */
export interface AIRouteDefinition extends RouteDescriptor {
  /** module that declares the controller */
  module?: {provider: any; metadata: any};
  /** provider of the controller, and the `@Controller` record `@AIController` also applies */
  controller: {provider: any; metadata: any};
  /** every metadata record of the controller, exactly as the decorators wrote them */
  allControllerMetadata: Array<IMetadata>;
  /** the method record, presented with a `POST` decorator - see {@link getAIRouteDefinitions} */
  method: IMetadata;
  /** the path the router serves */
  path?: string;
}

/**
 * @since 9.7.0
 * @function
 * @name getAIRouteDefinitions
 *
 * @description
 * The AI routes of a booted application, in the shape `@typeix/resty-swagger` documents.
 *
 * `pipeAI` registers each route with `router.post`, so neither document builder of
 * `@typeix/resty-swagger` finds them: `scanRoutes` keeps only controllers carrying a REST verb, and
 * `getRouteDefinitions` reads the same metadata. Pass these definitions next to the ones resty
 * returns and the `/agent/*` routes appear in the document.
 *
 * Each definition carries a `POST` decorator in place of the `@Chat` or `@Complete` one, because
 * the document builder derives the HTTP verb from the decorator name and skips anything that is not
 * a REST verb. Everything the builder reads besides the verb - `@ApiOperation`, `@ApiBody`,
 * `@ApiExcludeEndpoint`, a `@Body()` parameter, the declared parameter and return types - comes from
 * `allControllerMetadata`, which is passed through untouched, so those annotations still apply.
 *
 * @param moduleInjector the module injector of the application, as `pipeAI` receives it
 * @param rootModule the root module `pipeAI` was called with. `pipeAI` composes every AI path
 * against the **root** module path and never reads the path of a module that only holds the
 * controller, so pass it whenever the root declares one; omit it and the paths are composed from the
 * controller and the method alone, which is what is served when the root declares none
 * @returns one definition per `@Chat` and `@Complete` method, in the order `pipeAI` registers them
 *
 * @example
 * await pipeServer(server, Application);
 * await pipeAI(server, Application);
 *
 * const document = SwaggerModule.createDocumentFromDefinitions([
 *   ...getRouteDefinitions(moduleInjector),
 *   ...getAIRouteDefinitions(moduleInjector, Application)
 * ]);
 */
export function getAIRouteDefinitions(
  moduleInjector: {getAllMetadata(): Map<any, any>},
  rootModule?: Function
): Array<AIRouteDefinition> {
  const modulePath = isDefined(rootModule) ? getClassMetadata(Module, rootModule)?.args?.path : undefined;
  const definitions: Array<AIRouteDefinition> = [];
  for (const definition of scanAIControllers(moduleInjector)) {
    const moduleProvider = verifyProviders([definition.module])[0];
    for (const {kind, record} of definition.methods) {
      const options = record.args ?? {};
      definitions.push({
        module: {provider: moduleProvider, metadata: definition.moduleMetadata},
        controller: {provider: definition.provider, metadata: definition.controllerMetadata},
        allControllerMetadata: definition.metadata,
        method: {...record, decorator: POST},
        path: getAIRoutePath(modulePath, definition.controllerMetadata.path, options.path ?? String(record.propertyKey)),
        protocol: "ai",
        documentation: {
          produces: [kind === "chat" ? "text/event-stream" : "application/json"]
        }
      });
    }
  }
  return definitions;
}
