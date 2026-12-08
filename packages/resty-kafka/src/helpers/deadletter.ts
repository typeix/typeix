import {KafkaMessage, KafkaProducerSeam} from "../transport/types";

/**
 * The suffix a dead-letter topic gets when `deadLetter` is `true`.
 */
export const DEAD_LETTER_SUFFIX = ".dlt";

/**
 * @since 9.6.0
 * @function
 * @name deadLetterTopicOf
 *
 * @description
 * Where a failed record is republished.
 *
 * `true` (the default) publishes to `<topic>.dlt`, so the dead letters of one topic stay together and
 * a consumer can be pointed at them one topic at a time. A string names one topic for every failure,
 * which is what a central triage topic looks like. `false` disables it, and then a failure stops the
 * consumer instead of being moved aside — a deliberate choice: silently dropping a record is worse
 * than stopping.
 *
 * @param topic the topic the record came from
 * @param config the configured value
 */
export function deadLetterTopicOf(topic: string, config: boolean | string | undefined): string | undefined {
  if (config === false) {
    return undefined;
  }
  if (typeof config === "string") {
    return config;
  }
  return `${topic}${DEAD_LETTER_SUFFIX}`;
}

/**
 * @since 9.6.0
 * @function
 * @name deadLetterHeaders
 *
 * @description
 * The headers a dead letter carries.
 *
 * The original headers are kept, so triage sees exactly what the failing consumer saw, and the
 * metadata needed to replay the record is added: where it came from, why it failed, and when. A
 * replay tool needs nothing else — the value and the key are the record.
 *
 * Header names are prefixed to make them obviously package metadata rather than application data.
 *
 * @param message the failed record
 * @param error what went wrong
 * @param at epoch milliseconds of the failure
 */
export function deadLetterHeaders(message: KafkaMessage, error: unknown, at: number): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(message.headers ?? {})) {
    if (value === undefined) {
      continue;
    }
    headers[name] = Array.isArray(value) ?
      value.map(item => String(item)).join(",") :
      String(Buffer.isBuffer(value) ? value.toString("utf8") : value);
  }
  return {
    ...headers,
    "kafka-dlt-original-topic": message.topic,
    "kafka-dlt-original-partition": String(message.partition),
    "kafka-dlt-original-offset": message.offset,
    "kafka-dlt-error": error instanceof Error ? error.message : String(error),
    "kafka-dlt-error-class": error instanceof Error ? error.name : typeof error,
    "kafka-dlt-failed-at": String(at)
  };
}

/**
 * @since 9.6.0
 * @function
 * @name publishDeadLetter
 *
 * @description
 * Move a failed record aside.
 *
 * The key is preserved, so a dead letter lands on the same partition number the original did and the
 * order of failures follows the order of records. A broker failure while publishing is **not**
 * retried: the caller commits the offset anyway, because retrying into the same dead end is how a
 * partition stalls forever. The failure is reported through the returned value being `undefined`
 * only when dead-lettering is disabled; a publish error is thrown so the caller can log it.
 *
 * @param producer the producer of the transport
 * @param message the failed record
 * @param error what went wrong
 * @param config the configured value
 * @returns the topic it published to, or `undefined` when dead-lettering is disabled
 */
export async function publishDeadLetter(
  producer: KafkaProducerSeam,
  message: KafkaMessage,
  error: unknown,
  config: boolean | string | undefined
): Promise<string | undefined> {
  const topic = deadLetterTopicOf(message.topic, config);
  if (topic === undefined) {
    return undefined;
  }
  await producer.send(topic, message.value, {
    headers: deadLetterHeaders(message, error, Date.now()),
    ...(message.key === null ? {} : {key: message.key})
  });
  return topic;
}
