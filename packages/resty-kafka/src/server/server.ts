import {Logger} from "@typeix/logger";
import {createModuleInjector} from "@typeix/resty";
import {KafkaConfig, kafkaConfigurationOf, mergeKafkaConfiguration} from "../decorators/configuration";
import {getKafkaDefinitions, KafkaDefinition} from "../helpers/discovery";
import {tokenNamesOf} from "../helpers/params";
import {validateDefinitions, validateHandlerShape} from "../helpers/validate";
import {KafkaJsTransport} from "../transport/kafkajs";
import {KafkaTransport} from "../transport/types";
import {KafkaGroup, KafkaGroupLogger} from "./group";
import {KafkaHealth, KafkaHealthSnapshot} from "./health";
import {KafkaInterceptor} from "./interceptors";
import {KafkaProducer} from "./producer";

/**
 * @since 9.6.0
 * @interface
 * @name PipeKafkaOptions
 *
 * @description
 * What `pipeKafka` accepts on top of {@link KafkaConfig}.
 *
 * The extra fields belong to the pipe rather than to the application, because they describe *how* this
 * process runs — which client, which log sink — not what the application consumes.
 */
export interface PipeKafkaOptions extends Partial<KafkaConfig> {
  /**
   * The client seam.
   *
   * Supplying one skips {@link KafkaJsTransport} entirely, which is what a test does to publish over
   * the in-memory broker. It also makes `brokers` optional.
   */
  transport?: KafkaTransport;
  /** application wide interceptors, run before any controller's own */
  interceptors?: Array<KafkaInterceptor>;
  /** log sink, defaults to the application's `Logger` */
  logger?: KafkaGroupLogger;
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaHandle
 *
 * @description
 * What `pipeKafka` returns.
 *
 * There is no server object, unlike `pipeGrpc`: Kafka has no inbound listener to attach, and the
 * consumers start in the background. The handle is what a process needs in order to stop cleanly and
 * to answer a readiness probe.
 */
export interface KafkaHandle {
  /** the module injector the controllers resolve from */
  moduleInjector: any;
  /** one group per `groupId` */
  groups: Array<KafkaGroup>;
  /** the producer the application injects */
  producer: KafkaProducer;
  /**
   * Join the groups. Idempotent, and a no-op when `autoStart` already ran.
   *
   * Called explicitly with `autoStart: false`, which is how a test or a readiness gate controls when
   * consuming begins.
   */
  start(): Promise<void>;
  /**
   * Leave the groups, release every worker, flush the producer.
   *
   * A worker is revoked rather than abandoned, so an `afterRevoke` hook runs on the way out — a
   * deployment that expects its data settled needs that, and a rebalance only provides it by accident.
   */
  stop(): Promise<void>;
  /** the current state of every group, for a readiness probe or a metric */
  health(): KafkaHealthSnapshot;
}

/**
 * @since 9.6.0
 * @function
 * @name pipeKafka
 *
 * @description
 * Mount every `@KafkaController` of an application as a consumer group.
 *
 * Called after `pipeServer(server, Application)` when the process also serves HTTP, or on its own for a
 * worker — `createModuleInjector` builds the application graph either way, so no dummy server is
 * needed.
 *
 * Order matters: the controllers are discovered and **validated** before any consumer joins a group.
 * A pattern that matches nothing, a topic claimed twice in one group, or a `@KafkaBody()` on a batch
 * topic fails the boot with the controller named, instead of surfacing later as a partition that
 * quietly consumes nothing.
 *
 * @param Class the root module class
 * @param options transport options; win over `@KafkaConfiguration` per key
 * @returns the handle a process keeps for shutdown and readiness
 * @throws Error when no controller is declared, when `brokers` is missing, or when a controller is invalid
 *
 * @example
 * const kafka = await pipeKafka(Application);
 * const {status} = kafka.health();
 * process.on("SIGTERM", () => void kafka.stop());
 */
export async function pipeKafka(Class: Function, options: PipeKafkaOptions = {}): Promise<KafkaHandle> {
  const {transport: providedTransport, interceptors, logger: providedLogger, ...explicit} = options;
  const config = mergeKafkaConfiguration(kafkaConfigurationOf(Class), explicit) as Partial<KafkaConfig>;
  const {moduleInjector} = await createModuleInjector(Class);
  const injector = moduleInjector.getInjector(Class);
  const logger: KafkaGroupLogger | undefined = providedLogger ??
    (injector.has(Logger) ? injector.get(Logger) as KafkaGroupLogger : undefined);

  const definitions = getKafkaDefinitions(moduleInjector);
  if (definitions.length === 0) {
    /**
     * A worker with no controller consumes nothing and exits successfully, which looks like health.
     * The usual cause is a missing decorator or a controller left out of `controllers`.
     */
    throw new Error(
      "@KafkaController: no controller found - list it in @RootModule({controllers}) and decorate it with @KafkaController"
    );
  }
  const transport = providedTransport ?? transportOf(config);
  const available = await transport.topics();
  validateDefinitions(definitions, available);
  for (const definition of definitions) {
    validateHandlerShape(definition, tokenNamesOf(definition.allMetadata));
  }

  const producer = new KafkaProducer().attach(await transport.producer());
  /** published on the root injector, so `constructor(private readonly kafka: KafkaProducer)` resolves it */
  injector.set(KafkaProducer, producer);

  const groups = groupsOf(definitions).map(([groupId, scoped]) => new KafkaGroup(groupId, scoped, {
    moduleInjector,
    transport,
    config,
    ...(logger === undefined ? {} : {logger}),
    ...(interceptors === undefined ? {} : {interceptors})
  }));
  const health = new KafkaHealth(groups);
  let started = false;
  let stopped = false;

  const start = async (): Promise<void> => {
    if (started || stopped) {
      return;
    }
    started = true;
    for (const group of groups) {
      await group.start(available);
    }
  };

  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;
    for (const group of groups) {
      await group.stop();
    }
    await producer.disconnect();
    await transport.disconnect();
  };

  if (config.autoStart !== false) {
    await start();
  }
  if (logger?.debug !== undefined) {
    logger.debug(
      `kafka: ${groups.length} group(s) over ${available.length} known topic(s), ` +
      `${config.deadLetter === false ? "no " : ""}dead-lettering`
    );
  }
  return {moduleInjector, groups, producer, start, stop, health: () => health.snapshot()};
}

/**
 * The client the configuration describes.
 * @param config the effective configuration
 * @throws Error when `brokers` is missing
 */
function transportOf(config: Partial<KafkaConfig>): KafkaTransport {
  if (config.brokers === undefined || config.brokers.length === 0) {
    throw new Error(
      "@KafkaConfiguration: brokers is required - declare it on the root module, or pass a transport to pipeKafka"
    );
  }
  return new KafkaJsTransport({
    brokers: config.brokers,
    clientId: config.clientId,
    ssl: config.ssl,
    sasl: config.sasl,
    producer: config.producer,
    consumer: config.consumer
  });
}

/**
 * The controllers of each consumer group.
 *
 * One consumer per group, not per controller: a group is a subscription, and two controllers that
 * declare the same group must share its assignment.
 *
 * @param definitions every controller
 */
function groupsOf(definitions: Array<KafkaDefinition>): Array<[string, Array<KafkaDefinition>]> {
  const groups = new Map<string, Array<KafkaDefinition>>();
  for (const definition of definitions) {
    groups.set(definition.groupId, [...(groups.get(definition.groupId) ?? []), definition]);
  }
  return [...groups.entries()];
}
