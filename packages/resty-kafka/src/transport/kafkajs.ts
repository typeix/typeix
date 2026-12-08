import {Consumer, Kafka, Producer, SASLOptions} from "kafkajs";
import {
  ConsumerRunOptions,
  GroupAssignment,
  KafkaBatch,
  KafkaConsumerSeam,
  KafkaMessage,
  KafkaProducerSeam,
  KafkaTransport,
  TopicPartitionOffset
} from "./types";

/**
 * @since 9.6.0
 * @interface
 * @name KafkaJsTransportConfig
 *
 * @description
 * What {@link KafkaJsTransport} passes to the client.
 *
 * A subset of `KafkaConfig`: the parts that belong to the connection. Commit strategy, retry and
 * dead-lettering are the package's business, not the client's, so they are not here.
 */
export interface KafkaJsTransportConfig {
  /** `host:port` list */
  brokers: Array<string>;
  /** client id, shown in broker metrics */
  clientId?: string;
  /** TLS to the broker */
  ssl?: boolean;
  /** SASL credentials */
  sasl?: {mechanism: "plain" | "scram-sha-256" | "scram-sha-512"; username: string; password: string};
  /** producer tuning */
  producer?: {acks?: number; idempotent?: boolean; timeout?: number};
  /** consumer tuning */
  consumer?: {
    sessionTimeout?: number;
    heartbeatInterval?: number;
    maxBytesPerPartition?: number;
    partitionsConsumedConcurrently?: number;
  };
}

/**
 * @since 9.6.0
 * @class
 * @name KafkaJsTransport
 * @constructor
 *
 * @description
 * The client seam implemented over `kafkajs`.
 *
 * This is the only file that imports the client, which is what makes the seam worth having: the
 * group wiring, the dispatch and the whole test suite speak {@link KafkaTransport}, so swapping in
 * `@confluentinc/kafka-javascript` later touches this file and nothing else.
 *
 * Every consumer it hands out is remembered, because a process that forgets one keeps a group member
 * alive after shutdown and blocks the rebalance for the rest of the group.
 */
export class KafkaJsTransport implements KafkaTransport {
  private readonly client: Kafka;
  private readonly consumers: Array<KafkaJsConsumer> = [];
  private producerSeam?: KafkaJsProducer;

  /**
   * @param config connection settings
   * @param client the kafka client, when a caller already built one
   *
   * The client is injectable so the mapping — event payloads, the batch shape, pause versus resume —
   * can be verified without a broker. Everything that needs a real cluster is covered by the
   * `KAFKA_BROKERS` suite instead.
   */
  constructor(readonly config: KafkaJsTransportConfig, client?: Kafka) {
    this.client = client ?? new Kafka({
      brokers: config.brokers,
      clientId: config.clientId,
      ssl: config.ssl,
      sasl: saslOptions(config.sasl)
    });
  }

  async producer(): Promise<KafkaProducerSeam> {
    if (this.producerSeam === undefined) {
      this.producerSeam = new KafkaJsProducer(this.client, this.config.producer);
    }
    return this.producerSeam;
  }

  async consumer(config: {groupId: string; fromBeginning?: boolean}): Promise<KafkaConsumerSeam> {
    const consumer = new KafkaJsConsumer(this.client, this.config, config.groupId, config.fromBeginning === true);
    this.consumers.push(consumer);
    return consumer;
  }

  async topics(): Promise<Array<string>> {
    const admin = this.client.admin();
    await admin.connect();
    try {
      return await admin.listTopics();
    } finally {
      await admin.disconnect();
    }
  }

  async disconnect(): Promise<void> {
    for (const consumer of this.consumers) {
      await consumer.disconnect();
    }
    if (this.producerSeam !== undefined) {
      await this.producerSeam.disconnect();
    }
  }
}

/**
 * The SASL options of the client.
 *
 * Built per mechanism because kafkajs models it as a discriminated union — the mechanism decides
 * which fields exist — so passing the union through would not typecheck.
 *
 * @param sasl configured credentials
 */
function saslOptions(sasl: KafkaJsTransportConfig["sasl"]): SASLOptions | undefined {
  if (sasl === undefined) {
    return undefined;
  }
  switch (sasl.mechanism) {
    case "plain":
      return {mechanism: "plain", username: sasl.username, password: sasl.password};
    case "scram-sha-256":
      return {mechanism: "scram-sha-256", username: sasl.username, password: sasl.password};
    default:
      return {mechanism: "scram-sha-512", username: sasl.username, password: sasl.password};
  }
}

/**
 * @since 9.6.0
 * @class
 * @name KafkaJsProducer
 * @constructor
 *
 * @description
 * A producer that connects on first use.
 *
 * Connecting lazily matters for a consumer-only process: it never pays for a producer connection it
 * does not use.
 */
class KafkaJsProducer implements KafkaProducerSeam {
  private readonly producer: Producer;
  /** `acks` and `timeout` belong to a send, not to the client, in kafkajs 2 */
  private readonly sendConfig: {acks?: number; timeout?: number};
  private connected = false;

  /**
   * @param client the kafka client
   * @param config producer tuning
   */
  constructor(client: Kafka, config: {acks?: number; idempotent?: boolean; timeout?: number} = {}) {
    this.producer = client.producer(
      config.idempotent === undefined ? {} : {idempotent: config.idempotent}
    );
    this.sendConfig = {
      ...(config.acks === undefined ? {} : {acks: config.acks}),
      ...(config.timeout === undefined ? {} : {timeout: config.timeout})
    };
  }

  async send(
    topic: string,
    value: Buffer | null,
    options: {key?: Buffer; headers?: Record<string, string>; partition?: number} = {}
  ): Promise<void> {
    if (!this.connected) {
      await this.producer.connect();
      this.connected = true;
    }
    await this.producer.send({
      topic,
      ...this.sendConfig,
      messages: [{
        value,
        ...(options.key === undefined ? {} : {key: options.key}),
        ...(options.headers === undefined ? {} : {headers: options.headers}),
        ...(options.partition === undefined ? {} : {partition: options.partition})
      }]
    });
  }

  async disconnect(): Promise<void> {
    if (this.connected) {
      this.connected = false;
      await this.producer.disconnect();
    }
  }
}

/**
 * @since 9.6.0
 * @class
 * @name KafkaJsConsumer
 * @constructor
 *
 * @description
 * The client seam of one consumer group member.
 *
 * Two translations matter and nothing else does:
 *
 * 1. **Assignment.** `kafkajs` announces a settled group with `GROUP_JOIN`, whose
 *    `memberAssignment` is `{topic: partitions[]}` — exactly {@link GroupAssignment}. `REBALANCING`
 *    carries no partition list, so a revoke is only a signal; the diff is the caller's job.
 * 2. **The batch.** `commitOffsetsIfNecessary` lives on the `eachBatch` payload, not on the batch,
 *    so it is lifted onto {@link KafkaBatch} where a handler can reach it.
 */
class KafkaJsConsumer implements KafkaConsumerSeam {
  private readonly consumer: Consumer;
  private assignListener?: (assignment: GroupAssignment) => void;
  private revokeListener?: () => void;
  private crashListener?: (error: Error) => void;

  /**
   * @param client the kafka client
   * @param config connection settings
   * @param groupId the consumer group
   * @param fromBeginning read each partition from offset 0
   */
  constructor(
    client: Kafka,
    config: KafkaJsTransportConfig,
    private readonly groupId: string,
    private readonly fromBeginning: boolean
  ) {
    this.consumer = client.consumer({
      groupId,
      ...(config.consumer?.sessionTimeout === undefined ? {} : {sessionTimeout: config.consumer.sessionTimeout}),
      ...(config.consumer?.heartbeatInterval === undefined ? {} : {heartbeatInterval: config.consumer.heartbeatInterval}),
      ...(config.consumer?.maxBytesPerPartition === undefined ? {} : {maxBytesPerPartition: config.consumer.maxBytesPerPartition})
    });
    this.consumer.on(this.consumer.events.GROUP_JOIN, event => {
      this.assignListener?.(event.payload.memberAssignment as GroupAssignment);
    });
    this.consumer.on(this.consumer.events.REBALANCING, () => {
      this.revokeListener?.();
    });
    this.consumer.on(this.consumer.events.CRASH, event => {
      this.crashListener?.(event.payload.error);
    });
  }

  async subscribe(topics: Array<string>): Promise<void> {
    await this.consumer.connect();
    await this.consumer.subscribe({topics, fromBeginning: this.fromBeginning});
  }

  async run(options: ConsumerRunOptions): Promise<void> {
    await this.consumer.run({
      autoCommit: options.autoCommit,
      eachBatchAutoResolve: options.eachBatchAutoResolve,
      ...(options.partitionsConsumedConcurrently === undefined ?
        {} : {partitionsConsumedConcurrently: options.partitionsConsumedConcurrently}),
      eachBatch: async payload => {
        await options.eachBatch(toBatch(payload));
      }
    });
  }

  pause(partitions: Array<{topic: string; partitions?: Array<number>}>): () => void {
    this.consumer.pause(partitions);
    /** kafkajs 2 resumes by topic list, not by returning a closure, so the closure is built here */
    return () => this.consumer.resume(partitions);
  }

  async commitOffsets(offsets: Array<TopicPartitionOffset>): Promise<void> {
    await this.consumer.commitOffsets(offsets);
  }

  seek(offsets: Array<TopicPartitionOffset>): void {
    /** kafkajs seeks one topic-partition at a time */
    for (const entry of offsets) {
      this.consumer.seek({topic: entry.topic, partition: entry.partition, offset: entry.offset});
    }
  }

  async disconnect(): Promise<void> {
    await this.consumer.disconnect();
  }

  onAssign(listener: (assignment: GroupAssignment) => void): void {
    this.assignListener = listener;
  }

  onRevoke(listener: () => void): void {
    this.revokeListener = listener;
  }

  onCrash(listener: (error: Error) => void): void {
    this.crashListener = listener;
  }

  /** the group, for a log line */
  toString(): string {
    return `KafkaJsConsumer(${this.groupId})`;
  }
}

/**
 * Translate the client's batch into the seam's.
 *
 * The shape is deliberately identical except for where `commitOffsetsIfNecessary` sits, so the group
 * never has to know which client it is talking to.
 *
 * @param payload the `eachBatch` payload
 */
function toBatch(payload: any): KafkaBatch {
  return {
    topic: payload.batch.topic,
    partition: payload.batch.partition,
    highWatermark: payload.batch.highWatermark,
    messages: payload.batch.messages.map((message: any): KafkaMessage => ({
      topic: payload.batch.topic,
      partition: payload.batch.partition,
      offset: message.offset,
      key: message.key ?? null,
      value: message.value ?? null,
      headers: message.headers ?? {},
      timestamp: message.timestamp
    })),
    commitOffsetsIfNecessary: () => payload.commitOffsetsIfNecessary(),
    resolveOffset: (offset: string) => payload.resolveOffset(offset)
  };
}
