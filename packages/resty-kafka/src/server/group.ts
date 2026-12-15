import {Injector, verifyProviders} from "@typeix/di";
import {getTelemetry, runInTelemetrySpan} from "@typeix/resty";
import {CommitStrategy, KafkaConfig, RetryPolicy} from "../decorators/configuration";
import {Deserializer} from "../decorators/configuration";
import {KafkaContext} from "../decorators/params";
import {KafkaDefinition, KafkaHandler} from "../helpers/discovery";
import {decode, deserializerOf} from "../helpers/decode";
import {deadLetterTopicOf, publishDeadLetter} from "../helpers/deadletter";
import {resolveArguments, RecordScope} from "../helpers/params";
import {withRetry} from "../helpers/retry";
import {expandTopics, matchesTopic} from "../helpers/validate";
import {
  GroupAssignment,
  KafkaBatch,
  KafkaConsumerSeam,
  KafkaMessage,
  KafkaProducerSeam,
  KafkaTransport
} from "../transport/types";
import {applyInterceptors, interceptorContextOf, KafkaInterceptor} from "./interceptors";
import {KafkaGroupHealth, KafkaHealthSource, KafkaPartitionHealth} from "./health";

/**
 * @since 9.6.0
 * @interface
 * @name IKafkaLifecycle
 *
 * @description
 * A hook the package calls at the end of a partition assignment.
 *
 * typeix has no destroy hook — `IAfterConstruct` is the only lifecycle interface — so the one place a
 * Kafka controller genuinely needs to release something is named here instead of being invented in
 * `@typeix/di`. It runs **before** the injector is destroyed, so resources the controller opened in
 * `afterConstruct` are still reachable when it closes them.
 *
 * @example
 * class OrdersController implements IKafkaLifecycle {
 *   async afterRevoke(): Promise<void> {
 *     await this.buffer.flush();
 *   }
 * }
 */
export interface IKafkaLifecycle {
  /** release partition-scoped resources before the instance is destroyed */
  afterRevoke?(): void | Promise<void>;
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaGroupLogger
 *
 * @description
 * The log surface a group uses. `@typeix/logger`'s instance satisfies it.
 */
export interface KafkaGroupLogger {
  debug?(message: any): void;
  warn?(message: any): void;
  error?(message: any): void;
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaGroupDependencies
 *
 * @description
 * What a group needs from the host.
 */
export interface KafkaGroupDependencies {
  /** the module injector a partition injector is a child of */
  moduleInjector: any;
  /** the client seam */
  transport: KafkaTransport;
  /** commit strategy, retry, deserializer */
  config: Partial<KafkaConfig>;
  /** log sink */
  logger?: KafkaGroupLogger;
  /** application wide interceptors, run before a controller's own */
  interceptors?: Array<KafkaInterceptor>;
  /**
   * Called when the consumer itself fails.
   *
   * Separate from a handler failure: a crashed consumer stops fetching for the whole group, so the
   * process usually wants to exit and let the platform restart it.
   */
  onCrash?(error: Error): void;
}

/** one controller instance and the injector that owns it */
interface Instance {
  definition: KafkaDefinition;
  injector: Injector;
  controller: any;
}

/**
 * @since 9.6.0
 * @class
 * @name KafkaGroup
 * @constructor
 *
 * @description
 * One consumer per `groupId`, and the instance lifecycle of its controllers.
 *
 * The lifecycle is the whole point: a worker is created when a partition is **assigned** and destroyed
 * when it is **revoked**, because a rebalance moves partitions between members and any state a
 * controller accumulated for a partition would otherwise follow the wrong records.
 *
 * Two details of the client shape the code:
 *
 * 1. `REBALANCING` carries no partition list, so ownership is diffed from successive assignments.
 * 2. The assignment callback cannot be awaited by the client, so creating instances is tracked in
 *    {@link ready} and every batch waits for it before dispatching. A batch for a partition whose
 *    worker is not built yet would otherwise run against nothing.
 */
export class KafkaGroup implements KafkaHealthSource {
  private consumer?: KafkaConsumerSeam;
  /**
   * Instances of `scope: "partition"`, keyed by `topic/partition`.
   *
   * The promise is cached rather than the instance: two drains can overlap — the broker wakes the
   * consumer per append — and caching only the finished instance lets both build one, which would
   * give a partition two workers and reintroduce the state the scope exists to isolate.
   */
  private readonly instances = new Map<string, Promise<Instance>>();
  /** instances of `scope: "singleton"`, keyed by controller */
  private readonly singletons = new Map<KafkaDefinition, Promise<Instance>>();
  private assignment: GroupAssignment = {};
  private resume?: () => void;
  /** settles when the current assignment has been applied */
  private ready: Promise<void> = Promise.resolve();
  private failure?: Error;
  private stopped = false;
  private readonly deserializer: Deserializer;
  private readonly commitStrategy: CommitStrategy;
  private readonly retry: RetryPolicy | undefined;
  /** the producer a dead letter is published through, connected on first use */
  private producer?: Promise<KafkaProducerSeam>;
  /** how far this member has got on each partition, for the health snapshot */
  private readonly progress = new Map<string, {handledOffset: string; highWatermark: string}>();
  /** the expanded topics, kept outside `start` for the health snapshot */
  private topics: Array<string> = [];

  /**
   * @param groupId the consumer group
   * @param definitions every controller of this group
   * @param dependencies host services
   */
  constructor(
    readonly groupId: string,
    private readonly definitions: Array<KafkaDefinition>,
    private readonly dependencies: KafkaGroupDependencies
  ) {
    this.deserializer = deserializerOf(dependencies.config.deserializer);
    this.commitStrategy = dependencies.config.commit ?? "after-success";
    this.retry = dependencies.config.retry;
  }

  /**
   * Join the group and start consuming.
   *
   * @param available the topics the broker knows, for expanding a `prefix.*` pattern
   */
  async start(available: Array<string>): Promise<void> {
    this.topics = expandTopics(this.definitions, available);
    if (this.topics.length === 0) {
      throw new Error(`kafka group "${this.groupId}": no topic to subscribe to`);
    }
    const fromBeginning = this.definitions.some(definition => definition.fromBeginning);
    this.consumer = await this.dependencies.transport.consumer({groupId: this.groupId, fromBeginning});
    this.consumer.onAssign(assignment => this.onAssignment(assignment));
    this.consumer.onRevoke(() => this.onRevoke());
    this.consumer.onCrash(error => this.onCrash(error));
    await this.consumer.subscribe(this.topics);
    await this.consumer.run({
      /**
       * Always false: kafkajs commits before the handler returns when it is true, which would turn
       * every commit strategy into at-most-once.
       */
      autoCommit: false,
      eachBatchAutoResolve: false,
      eachBatch: batch => this.handleBatch(batch)
    });
    /**
     * The assignment a consumer learns during `run` has not necessarily been applied yet — the
     * callback cannot be awaited by the client. Waiting here means `start()` returns with the workers
     * that are already buildable actually built, so a caller can send its first record immediately.
     */
    await this.ready;
    if (this.failure !== undefined) {
      throw this.failure;
    }
    this.dependencies.logger?.debug?.(`kafka group "${this.groupId}" subscribed to ${this.topics.join(", ")}`);
  }

  /**
   * Leave the group and destroy every instance.
   *
   * Revoking on the way out matters: a worker that is only flushed by a rebalance leaks on a clean
   * shutdown, which is exactly when a deployment expects its data to be settled.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const instance of this.instances.values()) {
      await this.release(await instance);
    }
    this.instances.clear();
    for (const instance of this.singletons.values()) {
      await this.release(await instance);
    }
    this.singletons.clear();
    const consumer = this.consumer;
    this.consumer = undefined;
    if (consumer !== undefined) {
      await consumer.disconnect();
    }
  }

  /** the partitions this member currently owns, for a health snapshot */
  ownedPartitions(): GroupAssignment {
    return {...this.assignment};
  }

  /**
   * The state of this group, for a health snapshot.
   */
  health(): KafkaGroupHealth {
    const partitions: Array<KafkaPartitionHealth> = [];
    for (const [topic, owned] of Object.entries(this.assignment)) {
      for (const partition of owned) {
        const progress = this.progress.get(`${topic}/${partition}`);
        const highWatermark = progress?.highWatermark ?? null;
        const handledOffset = progress?.handledOffset ?? null;
        partitions.push({
          topic,
          partition,
          highWatermark,
          handledOffset,
          lag: lagOf(highWatermark, handledOffset)
        });
      }
    }
    return {
      groupId: this.groupId,
      topics: [...this.topics],
      running: this.consumer !== undefined && !this.stopped,
      partitions
    };
  }

  /**
   * Dispatch one partition batch.
   *
   * A batch handler receives the whole batch once. A single-record handler receives each record, so a
   * failure can be retried and committed on its own — which is why at-least-once is per record even
   * though the client fetches a batch.
   *
   * @param batch the fetched batch
   */
  private async handleBatch(batch: KafkaBatch): Promise<void> {
    await this.ready;
    if (this.failure !== undefined) {
      throw this.failure;
    }
    if (this.stopped) {
      return;
    }
    const definition = this.definitionOf(batch.topic);
    if (definition === undefined) {
      return;
    }
    const handler = handlerOf(definition, batch.topic);
    if (handler === undefined) {
      return;
    }
    const key = `${batch.topic}/${batch.partition}`;
    if (handler.batch) {
      const instance = await this.instanceOf(definition, key);
      /** the batch is one unit, so its last record is the offset that stands for all of it */
      const message = batch.messages[batch.messages.length - 1];
      try {
        const outcome = await withRetry(this.retry, () =>
          this.invokeChain(definition, instance, handler, {message, batch, context: this.contextOf(message)}));
        if (!outcome.ok) {
          for (const failed of batch.messages) {
            await this.fail(definition, instance, failed, outcome.error, outcome.attempts);
          }
        }
        if (this.commitStrategy !== "manual") {
          await this.commitThrough(message);
        }
        /**
         * The batch was handled, so the client may read past it. Resolving is unconditional — a
         * commit is not: `manual` and `batch-end` still move the fetch cursor here, because the
         * alternative is re-fetching the same records forever.
         */
        batch.resolveOffset(message.offset);
      } finally {
        this.progress.set(key, {handledOffset: message.offset, highWatermark: batch.highWatermark});
        if (definition.scope === "message") {
          await this.release(instance);
        }
      }
      return;
    }
    for (const message of batch.messages) {
      const instance = await this.instanceOf(definition, key);
      try {
        await this.dispatchRecord(definition, instance, handler, message);
      } finally {
        if (definition.scope === "message") {
          await this.release(instance);
        }
      }
    }
    /** `batch-end` saves the round trips: one commit for the whole fetch instead of one per record */
    if (this.commitStrategy === "batch-end") {
      await this.commitThrough(batch.messages[batch.messages.length - 1]);
    }
    const last = batch.messages[batch.messages.length - 1];
    /**
     * Every record was dispatched, so the client may read past the batch.
     *
     * Reached only when the whole loop finished: a record that throws (a retryable failure with
     * `deadLetter: false`) leaves this line unexecuted, the consumer stops, and a restart replays
     * from the last commit — which is the intended "stop rather than drop".
     */
    batch.resolveOffset(last.offset);
    this.progress.set(key, {
      handledOffset: last.offset,
      highWatermark: batch.highWatermark
    });
  }

  /**
   * Run one record through decoding, retry and the commit strategy.
   *
   * A record that cannot be decoded never reaches the handler: the same bytes fail again, so it goes
   * straight to the dead-letter topic. A handler failure is retried, and then dead-lettered.
   *
   * @param definition the controller
   * @param instance its worker
   * @param handler the `@Topic` handler
   * @param message the record
   */
  private async dispatchRecord(
    definition: KafkaDefinition,
    instance: Instance,
    handler: KafkaHandler,
    message: KafkaMessage
  ): Promise<void> {
    let body: unknown;
    try {
      body = decode(this.deserializer, message.value, message);
    } catch (error) {
      await this.fail(definition, instance, message, error, 0);
      await this.commitThrough(message);
      return;
    }
    const outcome = await withRetry(this.retry, () =>
      this.invokeChain(definition, instance, handler, {message, body, context: this.contextOf(message)}));
    if (!outcome.ok) {
      await this.fail(definition, instance, message, outcome.error, outcome.attempts);
      /** a dead-lettered record must not replay, so the offset moves past it whatever the strategy */
      await this.commitThrough(message);
      return;
    }
    if (this.commitStrategy === "after-success") {
      await this.commitThrough(message);
    }
  }

  /**
   * Account for a record that could not be handled.
   *
   * With dead-lettering disabled the failure is rethrown, which fails the batch and stops the
   * consumer: dropping the record silently would be worse than stopping. With it enabled the record is
   * republished and the caller commits past it, because a record that fails forever would otherwise
   * block its partition.
   *
   * @param definition the controller
   * @param instance its worker, for the `@OnKafkaError` hook
   * @param message the failed record
   * @param error what went wrong
   * @param attempts how many tries were made
   */
  private async fail(
    definition: KafkaDefinition,
    instance: Instance,
    message: KafkaMessage,
    error: unknown,
    attempts: number
  ): Promise<void> {
    const deadLetter = this.dependencies.config.deadLetter;
    const topic = deadLetterTopicOf(message.topic, deadLetter);
    if (topic !== undefined) {
      const where = `${message.topic}/${message.partition}@${message.offset}`;
      try {
        await publishDeadLetter(await this.producerSeam(), message, error, deadLetter);
        this.dependencies.logger?.warn?.(
          `kafka group "${this.groupId}": ${where} moved to "${topic}" after ${attempts} ` +
          `retr${attempts === 1 ? "y" : "ies"}: ${messageOf(error)}`
        );
      } catch (publishError) {
        /**
         * The offset still moves. Retrying a publish into the same dead end is how one poison record
         * stalls a partition forever, which is the failure mode the dead-letter topic exists to avoid.
         */
        this.dependencies.logger?.error?.(
          `kafka group "${this.groupId}": could not publish ${where} to "${topic}": ${messageOf(publishError)}`
        );
      }
    }
    await this.notifyFailure(definition, instance, message, error);
    if (topic === undefined) {
      throw error;
    }
  }

  /**
   * Call the controller's `@OnKafkaError` hook.
   *
   * The hook observes; it cannot intervene, because the record is already on its way to the
   * dead-letter topic by the time it runs. A throw from the hook is logged, never propagated — a
   * broken metric must not stop the group from moving on.
   *
   * @param definition the controller
   * @param instance its worker
   * @param message the failed record
   * @param error what went wrong
   */
  private async notifyFailure(
    definition: KafkaDefinition,
    instance: Instance,
    message: KafkaMessage,
    error: unknown
  ): Promise<void> {
    const hook = definition.error;
    if (hook === undefined) {
      return;
    }
    try {
      const hookKey = hook.propertyKey as string | symbol;
      const args = resolveArguments(instance.injector, definition.allMetadata, hookKey, {
        message,
        failure: error,
        context: this.contextOf(message)
      });
      await Reflect.get(instance.controller, hookKey).apply(instance.controller, args);
    } catch (hookError) {
      this.dependencies.logger?.error?.(
        `kafka group "${this.groupId}": @OnKafkaError on ${nameOf(definition)} threw: ${messageOf(hookError)}`
      );
    }
  }

  /**
   * The assignment settled: build the new workers, tear down the ones that moved, resume.
   * @param assignment the partitions this member now owns
   */
  private async applyAssignment(assignment: GroupAssignment): Promise<void> {
    this.assignment = assignment;
    const wanted = keysOf(assignment);
    for (const key of [...this.instances.keys()]) {
      if (wanted.has(key)) {
        continue;
      }
      const pending = this.instances.get(key) as Promise<Instance>;
      this.instances.delete(key);
      /** the partition moved, so this member can no longer speak about its lag */
      this.progress.delete(key);
      await this.release(await pending);
    }
    for (const key of wanted) {
      if (this.instances.has(key)) {
        continue;
      }
      const [topic] = key.split("/");
      const definition = this.definitionOf(topic);
      /**
       * Only the partition scope is tied to an assignment. A singleton is built on its first record
       * and a message-scoped worker on each record, so building either here would create an instance
       * nothing ever dispatches to — an `afterConstruct` with no matching `afterRevoke`.
       */
      if (definition === undefined || definition.scope !== "partition") {
        continue;
      }
      const pending = this.create(definition);
      this.instances.set(key, pending);
      await pending;
    }
    /** reading was paused while the group moved; it may continue now */
    this.resume?.();
    this.resume = undefined;
  }

  /**
   * The group is moving: stop reading so a half-processed batch is not committed by a member that is
   * about to lose the partition.
   */
  private onRevoke(): void {
    const paused = Object.entries(this.assignment).map(([topic, partitions]) => ({topic, partitions}));
    if (paused.length === 0 || this.consumer === undefined) {
      return;
    }
    this.resume = this.consumer.pause(paused);
  }

  /**
   * Build the worker of one definition.
   * @param definition the controller
   */
  private async create(definition: KafkaDefinition): Promise<Instance> {
    const injector = await Injector.createAndResolveChild(
      this.parentOf(definition),
      definition.provider,
      verifyProviders(definition.providers)
    );
    return {definition, injector, controller: injector.get(definition.provider.provide)};
  }

  /**
   * The instance a record is dispatched to.
   *
   * `singleton` is shared for the process, `message` is built and destroyed around the record, and
   * `partition` is the one the assignment built.
   *
   * @param definition the controller
   * @param key `topic/partition`
   */
  private async instanceOf(definition: KafkaDefinition, key: string): Promise<Instance> {
    if (definition.scope === "singleton") {
      return cached(this.singletons, definition, () => this.create(definition));
    }
    if (definition.scope === "message") {
      return this.create(definition);
    }
    return cached(this.instances, key, () => this.create(definition));
  }

  /**
   * Run a handler.
   * @param instance its controller instance
   * @param handler the `@Topic` handler
   * @param scope the record values
   */
  private async invoke(instance: Instance, handler: KafkaHandler, scope: RecordScope): Promise<void> {
    const {definition, controller, injector} = instance;
    const args = resolveArguments(injector, definition.allMetadata, handler.propertyKey, scope);
    await Reflect.get(controller, handler.propertyKey).apply(controller, args);
  }

  /**
   * Run a handler behind the interceptor chain.
   *
   * The chain is inside the retry on purpose: an interceptor that throws a transient error is retried
   * with the handler, while a refusal that can never succeed throws a `KafkaError` with
   * `retryable: false` and goes straight to the dead-letter topic.
   *
   * @param definition the controller
   * @param instance its worker
   * @param handler the `@Topic` handler
   * @param scope the record values
   */
  private async invokeChain(
    definition: KafkaDefinition,
    instance: Instance,
    handler: KafkaHandler,
    scope: RecordScope
  ): Promise<void> {
    const telemetry = getTelemetry(instance.injector) ?? getTelemetry(this.dependencies.moduleInjector);
    return await runInTelemetrySpan(
      telemetry,
      `kafka.process ${scope.message.topic}`,
      {
        kind: "internal",
        attributes: {
          "messaging.system": "kafka",
          "messaging.destination.name": scope.message.topic,
          "messaging.kafka.partition": scope.message.partition,
          "messaging.kafka.offset": scope.message.offset,
          "messaging.kafka.consumer.group": this.groupId,
          "messaging.kafka.message.attempt": scope.message.attempt ?? 1,
          "messaging.batch.message_count": scope.batch === undefined ? 1 : scope.batch.messages.length,
          "typeix.kafka.controller": definition.prototype?.name
        }
      },
      async () => {
        const interceptors = this.interceptorsOf(definition);
        if (interceptors.length === 0) {
          await this.invoke(instance, handler, scope);
          return;
        }
        await applyInterceptors(interceptors, interceptorContextOf(scope.message), () =>
          this.invoke(instance, handler, scope));
      }
    );
  }

  /**
   * The interceptor chain of a controller: the application's first, then its own.
   * @param definition the controller
   */
  private interceptorsOf(definition: KafkaDefinition): Array<KafkaInterceptor> {
    return [...(this.dependencies.interceptors ?? []), ...(definition.interceptors as Array<KafkaInterceptor>)];
  }

  /**
   * The handle a handler acts through.
   * @param message the record
   */
  private contextOf(message: KafkaMessage): KafkaContext {
    return {
      topic: message.topic,
      partition: message.partition,
      offset: message.offset,
      attempt: message.attempt ?? 1,
      commitOffsets: async () => {
        await this.commitThrough(message);
      },
      pause: (partitions?: Array<number>) => {
        this.resume = this.consumer?.pause([{
          topic: message.topic,
          partitions: partitions ?? [message.partition]
        }]);
      },
      resume: () => {
        this.resume?.();
        this.resume = undefined;
      },
      seek: (offset: string) => {
        this.consumer?.seek([{topic: message.topic, partition: message.partition, offset}]);
      }
    };
  }

  /**
   * Commit the offset after a record.
   * @param message the record
   */
  private async commitThrough(message: KafkaMessage): Promise<void> {
    await this.consumer?.commitOffsets([{
      topic: message.topic,
      partition: message.partition,
      offset: (BigInt(message.offset) + BigInt(1)).toString()
    }]);
  }

  /**
   * The producer a dead letter is published through.
   *
   * Connected on the first failure rather than at boot, so a process that never fails never opens a
   * producer connection.
   */
  private producerSeam(): Promise<KafkaProducerSeam> {
    if (this.producer === undefined) {
      this.producer = this.dependencies.transport.producer();
    }
    return this.producer;
  }

  /**
   * Close a worker: its hook first, the injector after, never one without the other.
   * @param instance the worker
   */
  private async release(instance: Instance): Promise<void> {
    try {
      const lifecycle = instance.controller as IKafkaLifecycle;
      if (typeof lifecycle.afterRevoke === "function") {
        await lifecycle.afterRevoke();
      }
    } catch (error) {
      this.dependencies.logger?.error?.(
        `kafka group "${this.groupId}": afterRevoke failed on ${nameOf(instance.definition)}: ${messageOf(error)}`
      );
    } finally {
      instance.injector.destroy();
    }
  }

  /**
   * The injector a worker hangs off.
   * @param definition the controller
   */
  private parentOf(definition: KafkaDefinition): Injector {
    const moduleInjector = this.dependencies.moduleInjector;
    if (typeof moduleInjector?.getInjector === "function") {
      return moduleInjector.getInjector(definition.module.provide) as Injector;
    }
    return moduleInjector as Injector;
  }

  /**
   * The controller that consumes a topic.
   * @param topic the topic
   */
  private definitionOf(topic: string): KafkaDefinition | undefined {
    return this.definitions.find(definition =>
      definition.handlers.some(handler => matchesTopic(handler.topic, topic))
    );
  }

  /**
   * Apply an assignment when it settles.
   *
   * The client does not await this listener, so the promise is kept and its failure is remembered:
   * a batch waits for it and rethrows, which surfaces a broken assignment as a consumer crash instead
   * of as a silent stall.
   *
   * @param assignment the new assignment
   */
  private onAssignment(assignment: GroupAssignment): void {
    this.ready = this.applyAssignment(assignment).catch((error: Error) => {
      this.failure = error;
      this.dependencies.logger?.error?.(
        `kafka group "${this.groupId}": could not apply the assignment: ${messageOf(error)}`
      );
    });
  }

  /**
   * Handle a consumer crash.
   * @param error the crash
   */
  private onCrash(error: Error): void {
    this.dependencies.logger?.error?.(`kafka group "${this.groupId}" crashed: ${messageOf(error)}`);
    this.dependencies.onCrash?.(error);
  }
}

/**
 * The `topic/partition` keys of an assignment.
 * @param assignment the assignment
 */
function keysOf(assignment: GroupAssignment): Set<string> {
  const keys = new Set<string>();
  for (const [topic, partitions] of Object.entries(assignment)) {
    for (const partition of partitions) {
      keys.add(`${topic}/${partition}`);
    }
  }
  return keys;
}

/**
 * The handler of a topic.
 *
 * An exact handler wins over a pattern, which is what makes `"orders.created"` and `"orders.*"` in one
 * controller a usable pair rather than an ambiguity.
 *
 * @param definition the controller
 * @param topic the topic
 */
function handlerOf(definition: KafkaDefinition, topic: string): KafkaHandler | undefined {
  return definition.handlers.find(handler => handler.topic === topic) ??
    definition.handlers.find(handler => matchesTopic(handler.topic, topic));
}

/**
 * Build once per key, sharing the promise with a concurrent caller.
 *
 * Caching the promise, not its result, is what makes a `wake()` that overlaps an in-flight drain safe:
 * the second caller joins the build instead of starting another.
 *
 * @param cache where built instances live
 * @param key the scope key
 * @param factory how to build
 */
function cached<K>(cache: Map<K, Promise<Instance>>, key: K, factory: () => Promise<Instance>): Promise<Instance> {
  const existing = cache.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const created = factory();
  cache.set(key, created);
  return created;
}

/**
 * The class name of a definition.
 * @param definition the controller
 */
function nameOf(definition: KafkaDefinition): string {
  return (definition.provider.provide as any)?.name ?? String(definition.provider.provide);
}

/**
 * Records fetched but not dispatched, from the last fetch's high watermark.
 *
 * Both are inclusive offsets, so the difference is the count. A partition with no baseline has an
 * unknown lag and reports `0` rather than a guess.
 *
 * @param highWatermark the broker's last offset
 * @param handledOffset the last offset this member dispatched
 */
function lagOf(highWatermark: string | null, handledOffset: string | null): number {
  if (highWatermark === null || handledOffset === null) {
    return 0;
  }
  const lag = BigInt(highWatermark) - BigInt(handledOffset);
  return lag <= BigInt("0") ? 0 : Number(lag);
}

/**
 * A message for a log line.
 * @param error the failure
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
