import {Inject} from "@typeix/di";

/**
 * Token holding the decoded single record.
 */
export const KAFKA_BODY = "@typeix:kafka:body";

/**
 * Token holding the whole partition batch.
 */
export const KAFKA_BATCH = "@typeix:kafka:batch";

/**
 * Token holding the record key.
 */
export const KAFKA_KEY = "@typeix:kafka:key";

/**
 * Token holding every record header.
 */
export const KAFKA_HEADERS = "@typeix:kafka:headers";

/**
 * Token prefix for one record header.
 */
export const KAFKA_HEADER = "@typeix:kafka:header:";

/**
 * Token holding the partition number.
 */
export const KAFKA_PARTITION = "@typeix:kafka:partition";

/**
 * Token holding the record offset.
 */
export const KAFKA_OFFSET = "@typeix:kafka:offset";

/**
 * Token holding the record timestamp.
 */
export const KAFKA_TIMESTAMP = "@typeix:kafka:timestamp";

/**
 * Token holding the per-record context.
 */
export const KAFKA_CONTEXT = "@typeix:kafka:context";

/**
 * Token holding the raw record.
 */
export const KAFKA_MESSAGE = "@typeix:kafka:message";

/**
 * Token holding the failure that sent a record to the dead-letter topic.
 */
export const KAFKA_FAILURE = "@typeix:kafka:failure";

/**
 * @since 9.6.0
 * @interface
 * @name KafkaContext
 *
 * @description
 * The per-record handle a handler can act through.
 *
 * Only what kafkajs actually offers: committing, pausing, seeking and reading the attempt count.
 */
export interface KafkaContext {
  /** topic the record came from */
  topic: string;
  /** partition */
  partition: number;
  /** offset of the record */
  offset: string;
  /**
   * How many times this record has been delivered.
   *
   * Starts at `1`; a retry inside the package does not change it, because that is one delivery.
   */
  attempt: number;
  /**
   * Commit up to and including this record.
   *
   * Only meaningful with `commit: "manual"`; the default commits after the handler succeeds.
   */
  commitOffsets(): Promise<void>;
  /**
   * Stop reading a partition until `resume`.
   * @param partitions partitions to pause, defaults to this record's
   */
  pause(partitions?: Array<number>): void;
  /** resume after `pause` */
  resume(): void;
  /**
   * Move the consumer back to an offset, for a handler that repairs data.
   * @param offset offset to return to
   */
  seek(offset: string): void;
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name KafkaBody
 *
 * @description
 * The decoded record.
 *
 * The deserializer is configured once, with `deserializer: "json"` by default, so a handler declares
 * the type it expects and receives it. A record that cannot be decoded never reaches the handler; it
 * goes to the dead-letter topic.
 */
export function KafkaBody(): ParameterDecorator {
  return Inject(KAFKA_BODY);
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name KafkaBatch
 *
 * @description
 * The whole partition batch, for `@Topic(topic, {batch: true})`.
 */
export function KafkaBatch(): ParameterDecorator {
  return Inject(KAFKA_BATCH);
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name KafkaMessage
 *
 * @description
 * The raw record, undecoded, for a handler that needs the bytes or the headers as sent.
 */
export function KafkaMessage(): ParameterDecorator {
  return Inject(KAFKA_MESSAGE);
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name KafkaKey
 *
 * @description
 * The record key as a string, or `undefined` when the producer sent none. Use `@KafkaMessage()` for
 * the bytes.
 */
export function KafkaKey(): ParameterDecorator {
  return Inject(KAFKA_KEY);
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name KafkaHeaders
 *
 * @description
 * Every record header as a record, first value winning for a repeated one.
 */
export function KafkaHeaders(): ParameterDecorator {
  return Inject(KAFKA_HEADERS);
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name KafkaHeader
 *
 * @description
 * One record header, `undefined` when the producer did not send it.
 * @param name header name, case sensitive
 */
export function KafkaHeader(name: string): ParameterDecorator {
  return Inject(KAFKA_HEADER + name);
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name KafkaPartition
 *
 * @description
 * The partition the record was read from.
 */
export function KafkaPartition(): ParameterDecorator {
  return Inject(KAFKA_PARTITION);
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name KafkaOffset
 *
 * @description
 * The record offset, as a string because Kafka offsets exceed 2^53.
 */
export function KafkaOffset(): ParameterDecorator {
  return Inject(KAFKA_OFFSET);
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name KafkaTimestamp
 *
 * @description
 * The broker timestamp, epoch milliseconds.
 */
export function KafkaTimestamp(): ParameterDecorator {
  return Inject(KAFKA_TIMESTAMP);
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name KafkaContextParam
 *
 * @description
 * The per-record handle: commit, pause, resume, seek.
 *
 * Named `KafkaContextParam` because `KafkaContext` is the interface it injects — a decorator and a
 * type with one name cannot both be exported from the same barrel.
 */
export function KafkaContextParam(): ParameterDecorator {
  return Inject(KAFKA_CONTEXT);
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name KafkaFailure
 *
 * @description
 * The error that sent a record to the dead-letter topic.
 *
 * Only meaningful on an `@OnKafkaError()` method: it is the reason the hook ran. A deserialization
 * failure arrives as a {@link KafkaError} with `retryable: false`; a handler failure arrives as
 * whatever the handler threw, or the last retry's error.
 *
 * @example
 * \@OnKafkaError()
 * async failed(\@KafkaFailure() error: Error, \@KafkaMessage() record: KafkaRecord): Promise<void> {}
 */
export function KafkaFailure(): ParameterDecorator {
  return Inject(KAFKA_FAILURE);
}
