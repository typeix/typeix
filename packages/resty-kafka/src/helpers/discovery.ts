import {Injector, IProvider, verifyProvider, verifyProviders} from "@typeix/resty";
import {IMetadata} from "@typeix/metadata";
import {KAFKA_CONTROLLER, KafkaScope, kafkaControllerOf} from "../decorators/controller";
import {KafkaHandlerMetadata, OnKafkaError, Topic} from "../decorators/handlers";

/**
 * Module metadata as this package reads it: the controllers a module declares.
 */
interface ModuleMetadata {
  controllers?: Array<IProvider | Function>;
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaHandler
 *
 * @description
 * One `@Topic` handler of a controller.
 */
export interface KafkaHandler {
  /** metadata of the decorator */
  metadata: IMetadata;
  /** property key on the controller */
  propertyKey: string | symbol;
  /** the topic, or a `prefix.*` pattern */
  topic: string;
  /** receive the whole batch */
  batch: boolean;
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaDefinition
 *
 * @description
 * One `@KafkaController`, resolved from module metadata.
 */
export interface KafkaDefinition {
  /** the controller provider */
  provider: IProvider;
  /** the module that declared it */
  module: IProvider;
  /** consumer group */
  groupId: string;
  /** per-injector providers */
  providers: Array<IProvider | Function>;
  /** per-controller interceptors */
  interceptors: Array<any>;
  /** instance lifetime */
  scope: KafkaScope;
  /** read each partition from the beginning */
  fromBeginning: boolean;
  /** every `@Topic` handler */
  handlers: Array<KafkaHandler>;
  /** the `@OnKafkaError` handler, when declared */
  error?: IMetadata;
  /** every metadata record of the class, for parameter resolution */
  allMetadata: Array<IMetadata>;
  /** the class, so `scope: "singleton"` can hold one instance */
  prototype: any;
}

/**
 * @since 9.6.0
 * @function
 * @name getKafkaDefinitions
 *
 * @description
 * Collect every `@KafkaController` from the module graph.
 *
 * The same walk the other transports use: iterate module metadata, keep the controllers carrying the
 * decorator. Validation is separate, so discovery never throws for a controller that could still be
 * reported with a useful message.
 *
 * @param moduleInjector the injector `pipeServer` or `createModuleInjector` produced
 */
export function getKafkaDefinitions(moduleInjector: any): Array<KafkaDefinition> {
  const definitions: Array<KafkaDefinition> = [];
  moduleInjector.getAllMetadata().forEach((moduleMetadata: ModuleMetadata, module: Function) => {
    verifyProviders(moduleMetadata.controllers ?? [])
      .filter((provider: IProvider) => kafkaControllerOf(targetOf(provider)) !== undefined)
      .forEach((provider: IProvider) => {
        const options = kafkaControllerOf(targetOf(provider)) as any;
        const allMetadata = Injector.Sync.getAllMetadataForTarget(provider);
        definitions.push({
          provider,
          module: verifyProvider(module),
          groupId: options.groupId,
          providers: options.providers ?? [],
          interceptors: options.interceptors ?? [],
          scope: options.scope ?? "partition",
          fromBeginning: options.fromBeginning === true,
          handlers: handlersOf(allMetadata),
          error: allMetadata.find(item => item.decorator === OnKafkaError && item.type === "method"),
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
 * The `@Topic` handlers of one controller.
 * @param allMetadata every metadata record of the class
 */
function handlersOf(allMetadata: Array<IMetadata>): Array<KafkaHandler> {
  const handlers: Array<KafkaHandler> = [];
  for (const record of allMetadata) {
    if (record.decorator !== Topic || record.type !== "method") {
      continue;
    }
    const metadata = (record.args ?? {}) as KafkaHandlerMetadata;
    handlers.push({
      metadata: record,
      propertyKey: record.propertyKey as string | symbol,
      topic: metadata.topic,
      batch: metadata.batch === true
    });
  }
  return handlers;
}

export {KAFKA_CONTROLLER};
