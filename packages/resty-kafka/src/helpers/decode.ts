import {Deserializer} from "../decorators/configuration";
import {KafkaError} from "../transport/types";

/**
 * @since 9.6.0
 * @function
 * @name deserializerOf
 *
 * @description
 * Turn the configured deserializer into a function.
 *
 * `"json"` and `"buffer"` are the two that need no configuration; anything else is used as it is. A
 * `"json"` decode failure is a `KafkaError` with `retryable: false`, because the same bytes will fail
 * again — the record belongs on the dead-letter topic, not in a retry loop.
 *
 * @param deserializer the configured decoder
 * @returns the decoder function
 */
export function deserializerOf(deserializer: "json" | "buffer" | Deserializer = "json"): Deserializer {
  if (typeof deserializer === "function") {
    return deserializer;
  }
  if (deserializer === "buffer") {
    return value => value;
  }
  return (value, message) => {
    if (value === null) {
      return null;
    }
    const text = value.toString("utf8");
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new KafkaError(
        `${message.topic}/${message.partition}@${message.offset}: payload is not valid JSON (${(error as Error).message})`,
        false
      );
    }
  };
}

/**
 * @since 9.6.0
 * @function
 * @name decode
 *
 * @description
 * Decode one record, wrapping a non-retryable decoder error.
 *
 * @param deserializer the decoder
 * @param value the bytes
 * @param message where the bytes came from, for the error
 */
export function decode(
  deserializer: Deserializer,
  value: Buffer | null,
  message: {topic: string; partition: number; offset: string}
): unknown {
  try {
    return deserializer(value, message);
  } catch (error) {
    if (error instanceof KafkaError) {
      throw error;
    }
    throw new KafkaError(
      `${message.topic}/${message.partition}@${message.offset}: ${(error as Error).message}`,
      false
    );
  }
}
