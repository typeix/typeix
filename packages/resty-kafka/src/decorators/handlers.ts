import {createMethodDecorator} from "@typeix/resty";

/**
 * @since 9.6.0
 * @interface
 * @name TopicOptions
 *
 * @description
 * Per-handler options.
 */
export interface TopicOptions {
  /**
   * Receive the whole partition batch instead of one record.
   *
   * A batch handler takes `@KafkaBatch()` and is the only place `@KafkaContext().commitOffsets()`
   * matters with `commit: "manual"`.
   */
  batch?: boolean;
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaHandlerMetadata
 *
 * @description
 * What a `@Topic` handler records.
 */
export interface KafkaHandlerMetadata extends TopicOptions {
  /** the topic, or a `prefix.*` pattern */
  topic: string;
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name Topic
 *
 * @description
 * Handle the records of a topic.
 *
 * The topic is either exact, `"orders.created"`, or a prefix, `"orders.*"`. Kafka has no deep
 * wildcard in a consumer subscription, so a pattern means "every topic starting with that prefix" and
 * is expanded when the group subscribes.
 *
 * @param topic exact topic, or `"prefix.*"`
 * @param options batch mode
 *
 * @example
 * \@Topic("orders.created")
 * async created(\@KafkaBody() order: OrderCreated): Promise<void> {}
 */
export function Topic(topic: string, options: TopicOptions = {}): MethodDecorator {
  if (typeof topic !== "string" || topic === "") {
    throw new Error("@Topic: a topic name is required");
  }
  if (topic.includes("*") && !topic.endsWith(".*")) {
    throw new Error(`@Topic("${topic}"): a pattern must be an exact topic or end in ".*"`);
  }
  return createMethodDecorator(Topic, {topic, batch: options.batch === true} as KafkaHandlerMetadata);
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name OnKafkaError
 *
 * @description
 * Observe a failure: a handler that threw after every retry, or a record that could not be decoded.
 *
 * The record is already on its way to the dead-letter topic when this runs; the hook is for logging
 * and metrics, not for intervening.
 */
export function OnKafkaError(): MethodDecorator {
  return createMethodDecorator(OnKafkaError, {});
}
