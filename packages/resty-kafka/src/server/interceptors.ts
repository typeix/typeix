import {KafkaMessage} from "../transport/types";
import {headersOf} from "../helpers/params";

/**
 * @since 9.6.0
 * @interface
 * @name KafkaInterceptorContext
 *
 * @description
 * What an interceptor sees of one record.
 *
 * Deliberately close to an http request context: a `path` built from the topic, the record headers,
 * and the caller's identity resolved by the interceptor itself. A rule written for a route therefore
 * reads the same way for a topic.
 */
export interface KafkaInterceptorContext {
  /** the topic as a path: `/orders.created`, so path rules apply unchanged */
  path: string;
  /** the topic */
  topic: string;
  /** the partition */
  partition: number;
  /** the offset */
  offset: string;
  /** the record headers, decoded */
  headers: Record<string, string>;
  /** the record key, when the producer sent one */
  key?: string;
  /** how many times this record has been delivered */
  attempt: number;
  /** the record itself, so an interceptor can read the payload */
  message: KafkaMessage;
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaInterceptor
 *
 * @description
 * Observe or refuse one record.
 *
 * The shape is `@typeix/resty`'s: a context, and a `next` that runs the rest of the chain. Throwing
 * refuses the record, and a refusal that cannot succeed on retry belongs in a `KafkaError` with
 * `retryable: false` so it goes straight to the dead-letter topic instead of burning the retry budget.
 */
export interface KafkaInterceptor {
  /**
   * @param context the record
   * @param next the rest of the chain
   */
  intercept(context: KafkaInterceptorContext, next: () => Promise<void>): Promise<void>;
}

/**
 * @since 9.6.0
 * @function
 * @name interceptorContextOf
 *
 * @description
 * The context an interceptor is given.
 *
 * @param message the record
 */
export function interceptorContextOf(message: KafkaMessage): KafkaInterceptorContext {
  return {
    path: `/${message.topic}`,
    topic: message.topic,
    partition: message.partition,
    offset: message.offset,
    headers: headersOf(message),
    ...(message.key === null ? {} : {key: message.key.toString("utf8")}),
    attempt: message.attempt ?? 1,
    message
  };
}

/**
 * @since 9.6.0
 * @function
 * @name applyInterceptors
 *
 * @description
 * Run the chain, outermost first.
 *
 * Application wide interceptors come before a controller's own, so a rule declared once covers every
 * controller and a controller can still add a narrower one. The same order `resty` uses for an http
 * request, which is what lets one rule set serve both transports.
 *
 * @param interceptors the chain
 * @param context the record
 * @param next the handler
 */
export async function applyInterceptors(
  interceptors: Array<KafkaInterceptor>,
  context: KafkaInterceptorContext,
  next: () => Promise<void>
): Promise<void> {
  const chain = [...interceptors];
  const step = async (index: number): Promise<void> => {
    const interceptor = chain[index];
    if (interceptor === undefined) {
      return next();
    }
    await interceptor.intercept(context, () => step(index + 1));
  };
  await step(0);
}
