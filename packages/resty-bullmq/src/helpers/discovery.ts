import {Injector, IProvider, verifyProvider, verifyProviders} from "@typeix/resty";
import {IMetadata} from "@typeix/metadata";
import {BULLMQ_CONTROLLER, BullMQScope, bullmqControllerOf} from "../decorators/controller";
import {BullMQHandlerMetadata, Job, OnJobError} from "../decorators/handlers";
import type {BullMQInterceptor} from "../server/interceptors";

/**
 * Module metadata as this package reads it: the controllers a module declares.
 */
interface ModuleMetadata {
  controllers?: Array<IProvider | Function>;
}

/**
 * @since 9.8.0
 * @interface
 * @name BullMQHandler
 *
 * @description
 * One `@Job` handler of a controller.
 */
export interface BullMQHandler {
  /** metadata of the decorator */
  metadata: IMetadata;
  /** property key on the controller */
  propertyKey: string | symbol;
  /** the job name, or `"*"` */
  name: string;
}

/**
 * @since 9.8.0
 * @interface
 * @name BullMQDefinition
 *
 * @description
 * One `@BullMQController`, resolved from module metadata.
 */
export interface BullMQDefinition {
  /** the controller provider */
  provider: IProvider;
  /** the module that declared it */
  module: IProvider;
  /** the queue it consumes */
  queue: string;
  /** per-injector providers */
  providers: Array<IProvider | Function>;
  /** per-controller interceptors */
  interceptors: Array<BullMQInterceptor>;
  /** instance lifetime */
  scope: BullMQScope;
  /** worker concurrency declared on the controller, when any */
  concurrency?: number;
  /** every `@Job` handler */
  handlers: Array<BullMQHandler>;
  /** the `@OnJobError` handler, when declared */
  error?: IMetadata;
  /** every metadata record of the class, for parameter resolution */
  allMetadata: Array<IMetadata>;
  /** the class */
  prototype: any;
}

/**
 * @since 9.8.0
 * @function
 * @name getBullMQDefinitions
 *
 * @description
 * Collect every `@BullMQController` from the module graph.
 *
 * The same walk the other transports use: iterate module metadata, keep the controllers carrying the
 * decorator. Validation is separate, so discovery never throws for a controller that could still be
 * reported with a useful message.
 *
 * @param moduleInjector the injector `pipeServer` or `createModuleInjector` produced
 */
export function getBullMQDefinitions(moduleInjector: any): Array<BullMQDefinition> {
  const definitions: Array<BullMQDefinition> = [];
  moduleInjector.getAllMetadata().forEach((moduleMetadata: ModuleMetadata, module: Function) => {
    verifyProviders(moduleMetadata.controllers ?? [])
      .filter((provider: IProvider) => bullmqControllerOf(targetOf(provider)) !== undefined)
      .forEach((provider: IProvider) => {
        const options = bullmqControllerOf(targetOf(provider)) as any;
        const allMetadata = Injector.Sync.getAllMetadataForTarget(provider);
        definitions.push({
          provider,
          module: verifyProvider(module),
          queue: options.queue,
          providers: options.providers ?? [],
          interceptors: options.interceptors ?? [],
          scope: options.scope ?? "job",
          concurrency: options.concurrency,
          handlers: handlersOf(allMetadata),
          error: allMetadata.find(item => item.decorator === OnJobError && item.type === "method"),
          allMetadata,
          prototype: targetOf(provider)
        });
      });
  });
  return definitions;
}

/**
 * The class behind a provider.
 * @param provider the provider
 */
function targetOf(provider: IProvider): Function {
  return (provider as any).useClass ?? provider.provide;
}

/**
 * The `@Job` handlers of one controller.
 * @param allMetadata every metadata record of the class
 */
function handlersOf(allMetadata: Array<IMetadata>): Array<BullMQHandler> {
  const handlers: Array<BullMQHandler> = [];
  for (const record of allMetadata) {
    if (record.decorator !== Job || record.type !== "method") {
      continue;
    }
    const metadata = (record.args ?? {}) as BullMQHandlerMetadata;
    handlers.push({
      metadata: record,
      propertyKey: record.propertyKey as string | symbol,
      name: metadata.name
    });
  }
  return handlers;
}

export {BULLMQ_CONTROLLER};
