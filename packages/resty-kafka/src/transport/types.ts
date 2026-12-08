/**
 * @since 9.6.0
 * @interface
 * @name KafkaMessage
 *
 * @description
 * One record, in the shape the dispatch layer reads.
 *
 * Deliberately not kafkajs' `KafkaMessage`: a custom transport, or the in-memory one used by the
 * suite, must be able to produce the same thing without importing the client.
 */
export interface KafkaMessage {
  /** the topic it came from */
  topic: string;
  /** partition it was read from */
  partition: number;
  /** its offset within that partition */
  offset: string;
  /** the key, as bytes; `null` when the producer sent none */
  key: Buffer | null;
  /** the payload, still encoded */
  value: Buffer | null;
  /** record headers */
  headers: Record<string, Buffer | string | Array<Buffer> | undefined>;
  /** broker timestamp, epoch milliseconds */
  timestamp: string;
  /** number of times this record has been delivered to this group */
  attempt?: number;
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaBatch
 *
 * @description
 * A fetch response for one partition, which is the unit a handler may commit.
 */
export interface KafkaBatch {
  /** the topic */
  topic: string;
  /** the partition */
  partition: number;
  /** records, in offset order */
  messages: Array<KafkaMessage>;
  /** the highest offset the broker knows for the partition */
  highWatermark: string;
  /**
   * Commit the offsets of these messages.
   *
   * Present so `commit: "manual"` has something to call; a transport that cannot commit omits it.
   */
  commitOffsetsIfNecessary?: () => Promise<void>;
  /**
   * Tell the client how far this batch was handled.
   *
   * This is **not** a commit: it moves the client's fetch cursor so the next fetch starts after
   * `offset`. The group always runs with `eachBatchAutoResolve: false`, which means nothing advances
   * that cursor unless the handler calls this — the client then re-fetches the same records forever
   * while the committed offset moves on, which looks healthy from the outside (lag 0, no errors) and
   * silently reprocesses every record.
   *
   * The offset is the last record that was **handled**, and the client resumes after it.
   */
  resolveOffset: (offset: string) => void;
}

/**
 * @since 9.6.0
 * @interface
 * @name TopicPartitionOffset
 *
 * @description
 * Where a consumer should resume.
 */
export interface TopicPartitionOffset {
  /** the topic */
  topic: string;
  /** the partition */
  partition: number;
  /** offset, as a string because Kafka offsets exceed 2^53 */
  offset: string;
}

/**
 * @since 9.6.0
 * @interface
 * @name ConsumerRunOptions
 *
 * @description
 * How a group consumes.
 *
 * `autoCommit` being `false` is not an optimisation — it is the difference between at-least-once and
 * at-most-once, because kafkajs otherwise commits before the handler returns.
 */
export interface ConsumerRunOptions {
  /** must be `false` for commit-after-success */
  autoCommit: boolean;
  /** process a whole partition batch at once */
  eachBatch: (batch: KafkaBatch) => Promise<void>;
  /** kafkajs resolves offsets itself unless this is false, so a manual commit needs it */
  eachBatchAutoResolve: boolean;
  /** partitions in flight per consumer */
  partitionsConsumedConcurrently?: number;
}

/**
 * @since 9.6.0
 * @interface
 * @name GroupAssignment
 *
 * @description
 * Partitions a group currently owns, keyed by topic.
 */
export interface GroupAssignment {
  /** `{topic: partitions[]}` */
  [topic: string]: Array<number>;
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaConsumerSeam
 *
 * @description
 * The consumer surface this package needs, and nothing more.
 */
export interface KafkaConsumerSeam {
  /** join the group and subscribe */
  subscribe(topics: Array<string>): Promise<void>;
  /** start fetching */
  run(options: ConsumerRunOptions): Promise<void>;
  /** pause the given partitions, returning the resume function */
  pause(partitions: Array<{topic: string; partitions?: Array<number>}>): () => void;
  /** commit explicit offsets */
  commitOffsets(offsets: Array<TopicPartitionOffset>): Promise<void>;
  /**
   * Move the consumer to an offset.
   *
   * Used by `@KafkaContextParam().seek()` for a handler that repairs data: reading the same
   * partition again from a known-good point is the only way to correct what a handler wrote.
   */
  seek(offsets: Array<TopicPartitionOffset>): void;
  /** stop and leave the group */
  disconnect(): Promise<void>;
  /**
   * Called with the new assignment whenever the group settles.
   *
   * kafkajs has no "revoked" callback, so teardown is derived here by diffing successive
   * assignments. `REBALANCING` fires before this and carries no partition list.
   */
  onAssign(listener: (assignment: GroupAssignment) => void): void;
  /** called when the group starts rebalancing, before the assignment changes */
  onRevoke(listener: () => void): void;
  /** called when the consumer crashes */
  onCrash(listener: (error: Error) => void): void;
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaProducerSeam
 *
 * @description
 * What a handler needs in order to publish.
 */
export interface KafkaProducerSeam {
  /**
   * Publish one record.
   *
   * A `null` value is a tombstone: it tells a compacted topic to forget the key, which is the only
   * way to delete under log compaction.
   *
   * @param topic destination topic
   * @param value payload
   * @param options key, headers, partition
   */
  send(
    topic: string,
    value: Buffer | null,
    options?: {key?: Buffer; headers?: Record<string, string>; partition?: number}
  ): Promise<void>;
  /** flush and disconnect */
  disconnect(): Promise<void>;
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaTransport
 *
 * @description
 * The client seam.
 *
 * One implementation speaks to a real broker through kafkajs; another is in memory, which is what
 * keeps the test suite hermetic. A different client — `@confluentinc/kafka-javascript`, for its
 * librdkafka failover — becomes a configuration value rather than a rewrite.
 */
export interface KafkaTransport {
  /** a producer */
  producer(): Promise<KafkaProducerSeam>;
  /** a consumer in the given group */
  consumer(config: {groupId: string; fromBeginning?: boolean}): Promise<KafkaConsumerSeam>;
  /**
   * The topics the broker currently knows.
   *
   * Needed to expand a `prefix.*` pattern into the exact subscriptions Kafka requires, and to fail
   * a boot whose pattern matches nothing.
   */
  topics(): Promise<Array<string>>;
  /** release everything */
  disconnect(): Promise<void>;
}

/**
 * @since 9.6.0
 * @class
 * @name KafkaError
 * @constructor
 *
 * @description
 * A failure that carries whether a retry could help.
 *
 * A deserialization failure is never retryable — the same bytes fail again — so it goes straight to
 * the dead-letter topic instead of burning the retry budget.
 */
export class KafkaError extends Error {
  /**
   * @param message what went wrong
   * @param retryable whether another attempt could succeed
   */
  constructor(message: string, readonly retryable = true) {
    super(message);
    this.name = "KafkaError";
  }
}
