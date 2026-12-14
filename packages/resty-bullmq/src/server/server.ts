import {Logger} from "@typeix/logger";
import {createModuleInjector} from "@typeix/resty";
import {
  BullMQConfig,
  bullmqConfigurationOf,
  mergeBullMQConfiguration,
  validateBullMQConfiguration
} from "../decorators/configuration";
import {getBullMQDefinitions} from "../helpers/discovery";
import {validateDefinitions} from "../helpers/validate";
import {BullMQJsTransport} from "../transport/bullmq";
import {BullMQTransport} from "../transport/types";
import {BullMQHealth, BullMQHealthSnapshot} from "./health";
import {BullMQInterceptor} from "./interceptors";
import {QueueProducer} from "./producer";
import {BullMQLogger, BullMQWorker} from "./worker";

/**
 * @since 9.8.0
 * @interface
 * @name PipeBullMQOptions
 *
 * @description
 * What `pipeBullMQ` accepts on top of {@link BullMQConfig}.
 *
 * The extra fields describe how this process runs — which client, which log sink — not what the
 * application consumes.
 */
export interface PipeBullMQOptions extends Partial<BullMQConfig> {
  /**
   * The client seam.
   *
   * Supplying one skips {@link BullMQJsTransport}, which is what a test does to run over the
   * in-memory transport. It also makes `connection` optional.
   */
  transport?: BullMQTransport;
  /** application wide interceptors, run before any controller's own */
  interceptors?: Array<BullMQInterceptor>;
  /** log sink, defaults to the application's `Logger` */
  logger?: BullMQLogger;
}

/**
 * @since 9.8.0
 * @interface
 * @name BullMQHandle
 *
 * @description
 * What `pipeBullMQ` returns.
 *
 * A queue application has no inbound listener to attach, so the handle is what a process keeps to
 * start consuming after a readiness gate, stop cleanly, and answer a readiness probe.
 */
export interface BullMQHandle {
  /** the module injector the controllers resolve from */
  moduleInjector: any;
  /** one worker per queue */
  workers: Array<BullMQWorker>;
  /** the producer the application injects */
  producer: QueueProducer;
  /**
   * Start the workers. Idempotent, and a no-op when `autoStart` already ran.
   */
  start(): Promise<void>;
  /**
   * Stop the workers, wait for in-flight jobs, destroy held instances and close the transport.
   */
  stop(): Promise<void>;
  /** the current state of every queue worker, for a readiness probe or a metric */
  health(): BullMQHealthSnapshot;
}

/** root modules `pipeBullMQ` already ran for, so a second call cannot double-start workers */
const PIPED = new WeakMap<Function, BullMQHandle>();

/**
 * @since 9.8.0
 * @function
 * @name pipeBullMQ
 *
 * @description
 * Mount every `@BullMQController` of an application as BullMQ worker(s).
 *
 * Called after `pipeServer(server, Application)` when the process also serves HTTP, or on its own
 * for a worker — `createModuleInjector` reuses the graph `pipeServer` built, or builds it when the
 * process has no HTTP server.
 *
 * Order matters: the controllers are discovered and **validated** before any worker starts. A
 * controller without a `@Job` handler, a job name claimed twice on the same queue, or conflicting
 * concurrency fails the boot with the controller named.
 *
 * @param Class the root module class
 * @param options transport options; win over `@BullMQConfiguration` per key
 * @returns the handle a process keeps for shutdown and readiness
 * @throws Error when no controller is declared, when `connection` is missing, or when a controller is invalid
 *
 * @example
 * const queue = await pipeBullMQ(Application);
 * const {status} = queue.health();
 * process.on("SIGTERM", () => void queue.stop());
 */
export async function pipeBullMQ(Class: Function, options: PipeBullMQOptions = {}): Promise<BullMQHandle> {
  const {transport: providedTransport, interceptors, logger: providedLogger, ...explicit} = options;
  const existing = PIPED.get(Class);
  if (existing !== undefined) {
    const existingInjector = existing.moduleInjector?.getInjector?.(Class);
    const existingLogger: BullMQLogger | undefined = providedLogger ??
      (existingInjector?.has(Logger) ? existingInjector.get(Logger) : undefined);
    existingLogger?.warn?.("[resty-bullmq] the application is already piped, ignoring the second pipeBullMQ call");
    return existing;
  }
  const config = mergeBullMQConfiguration(bullmqConfigurationOf(Class), explicit) as Partial<BullMQConfig>;
  validateBullMQConfiguration(config, providedTransport === undefined);
  const {moduleInjector} = await createModuleInjector(Class);
  const injector = moduleInjector.getInjector(Class);
  const logger: BullMQLogger | undefined = providedLogger ??
    (injector.has(Logger) ? injector.get(Logger) as BullMQLogger : undefined);

  const definitions = getBullMQDefinitions(moduleInjector);
  if (definitions.length === 0) {
    throw new Error(
      "@BullMQController: no controller found - list it in @RootModule({controllers}) and decorate it with @BullMQController"
    );
  }
  validateDefinitions(definitions);
  const transport = providedTransport ?? transportOf(config);
  const producer = new QueueProducer().attach(transport, config.defaultJobOptions);
  /**
   * Published on the shared injector so a service in any module can inject `QueueProducer`, not
   * only a provider of the root module.
   */
  const shared: any = moduleInjector.getSharedInjector();
  if (shared !== undefined && shared !== null) {
    if (shared.has(QueueProducer)) {
      shared.override(QueueProducer, producer);
    } else {
      shared.set(QueueProducer, producer);
    }
  }

  const queues = [...new Set(definitions.map(definition => definition.queue))].sort();
  const workers = queues.map(queue => new BullMQWorker(
    queue,
    definitions.filter(definition => definition.queue === queue),
    {
      moduleInjector,
      transport,
      config,
      ...(logger === undefined ? {} : {logger}),
      ...(interceptors === undefined ? {} : {interceptors})
    }
  ));
  const health = new BullMQHealth(workers);
  let started = false;
  let stopped = false;

  const start = async (): Promise<void> => {
    if (started || stopped) {
      return;
    }
    started = true;
    for (const worker of workers) {
      await worker.start();
    }
  };

  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;
    for (const worker of workers) {
      await worker.stop();
    }
    producer.detach();
    await transport.disconnect();
  };

  if (config.autoStart !== false) {
    await start();
  }
  if (logger?.debug !== undefined) {
    logger.debug(
      `bullmq: ${workers.length} queue(s), ${definitions.length} controller(s), ` +
      `${definitions.reduce((count, definition) => count + definition.handlers.length, 0)} handler(s)`
    );
  }
  const handle: BullMQHandle = {moduleInjector, workers, producer, start, stop, health: () => health.snapshot()};
  PIPED.set(Class, handle);
  return handle;
}

/**
 * The client the configuration describes.
 * @param config the effective configuration
 * @throws Error when `connection` is missing
 */
function transportOf(config: Partial<BullMQConfig>): BullMQTransport {
  return new BullMQJsTransport({
    connection: config.connection,
    prefix: config.prefix,
    defaultJobOptions: config.defaultJobOptions
  });
}
