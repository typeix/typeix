import {createClassDecorator, IMetadata} from "@typeix/metadata";
import {IProvider, verifyProviders} from "@typeix/di";
import {Controller, IControllerMetadata} from "@typeix/resty";
import {isFunction} from "@typeix/utils";
import {findDecorator, getTargetMetadata} from "../helpers/metadata";
import {AIModuleRecord} from "../interfaces";
import {AI_METHOD_DECORATORS} from "./methods";

/**
 * @since 9.6.0
 * @interface
 * @name AIControllerOptions
 *
 * @description
 * Options of an `@AIController` class.
 *
 * `providers` and `interceptors` mean exactly what they mean on a resty `@Controller`: the first
 * are built per request from the module injector, the second join the chain of the routes of this
 * controller only.
 */
export interface AIControllerOptions {
  /** mount path of the controller, appended to the module path */
  path?: string;
  /** providers built for every request that reaches one of its routes */
  providers?: Array<IProvider | Function>;
  /** interceptors of the routes of this controller */
  interceptors?: Array<any>;
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name AIController
 *
 * @description
 * Declare a controller whose routes are AI endpoints.
 *
 * The class still has to be listed in `@RootModule({controllers})`, and it is discovered by
 * `pipeAI` from the live module injector - the same walk `pipeServer` does for ordinary routes.
 *
 * The decorator also applies resty's own `@Controller` record. That is not duplication: resty
 * builds a route from the `Controller` metadata of a class (`createRouteDefinition` reads it,
 * `createRouteHandler` takes the providers from it), so a class carrying only an AI record would
 * be invisible to the router. `pipeServer` ignores the class either way, because it only registers
 * methods decorated with a HTTP verb.
 *
 * @param options mount path, providers and interceptors
 * @returns `ClassDecorator`
 *
 * @example
 * \@AIController({path: "/agent", providers: [OrderTools]})
 * class AgentController {
 *   \@Chat({model: "fast"})
 *   async support(\@Messages() messages: Array<any>): Promise<void> {}
 * }
 */
export function AIController(options: AIControllerOptions = {}): ClassDecorator {
  const decorate = createClassDecorator(AIController, {...options});
  const controller = Controller({
    path: options.path ?? "/",
    providers: options.providers,
    interceptors: options.interceptors
  });
  return (target: Function): void => {
    controller(target);
    decorate(target);
  };
}

/**
 * @since 9.6.0
 * @interface
 * @name AIControllerDefinition
 *
 * @description
 * One `@AIController` method `pipeAI` registers a route for.
 */
export interface AIControllerDefinition {
  /** module that declares the controller, its injector owns the controller instance */
  module: Function;
  /** metadata of that module */
  moduleMetadata: AIModuleRecord;
  /** provider of the controller class */
  provider: IProvider;
  /** the controller class */
  controllerClass: Function;
  /** every metadata record of the controller */
  metadata: Array<IMetadata>;
  /** the `Controller` record of the class */
  controllerMetadata: IControllerMetadata;
  /** the AI methods of the class, in declaration order */
  methods: Array<{kind: "chat" | "complete"; record: IMetadata}>;
}

/**
 * @since 9.6.0
 * @function
 * @name scanAIControllers
 *
 * @description
 * Collect the AI routes of a booted application.
 *
 * Read from the live module injector rather than from the class, so the routes match what
 * dependency injection provides - the reason `pipeGraphQL` scans resolvers the same way.
 *
 * @param moduleInjector the module injector of the application
 * @returns every `@Chat` and `@Complete` method of every `@AIController`
 */
export function scanAIControllers(
  moduleInjector: {getAllMetadata(): Map<any, any>}
): Array<AIControllerDefinition> {
  const result: Array<AIControllerDefinition> = [];
  for (const [moduleClass, moduleMetadata] of moduleInjector.getAllMetadata()) {
    const controllers = (moduleMetadata as AIModuleRecord)?.controllers;
    for (const provider of verifyProviders(controllers ?? [])) {
      const controllerClass = provider.useClass ?? provider.provide;
      if (!isFunction(controllerClass)) {
        continue;
      }
      const metadata = getTargetMetadata(controllerClass);
      const controllerMetadata: IControllerMetadata = findDecorator(metadata, Controller)?.args;
      if (controllerMetadata === undefined) {
        continue;
      }
      const methods: Array<{kind: "chat" | "complete"; record: IMetadata}> = [];
      for (const entry of AI_METHOD_DECORATORS) {
        for (const record of metadata) {
          if (record.decorator === entry.decorator && record.type === "method") {
            methods.push({kind: entry.kind, record});
          }
        }
      }
      if (methods.length > 0) {
        result.push({
          module: moduleClass,
          moduleMetadata: moduleMetadata as AIModuleRecord,
          provider,
          controllerClass,
          metadata,
          controllerMetadata,
          methods
        });
      }
    }
  }
  return result;
}
