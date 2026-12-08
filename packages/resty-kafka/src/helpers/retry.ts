import {RetryPolicy} from "../decorators/configuration";
import {KafkaError} from "../transport/types";

/**
 * The retry policy this package applies when none is configured.
 */
export const DEFAULT_RETRY: Required<RetryPolicy> & {backoff: Required<NonNullable<RetryPolicy["backoff"]>>} = {
  attempts: 3,
  backoff: {initial: 200, max: 5_000, factor: 2}
};

/**
 * @since 9.6.0
 * @interface
 * @name RetryOutcome
 *
 * @description
 * What happened, for the caller that has to decide between committing and dead-lettering.
 */
export interface RetryOutcome<T> {
  /** whether the handler eventually succeeded */
  ok: boolean;
  /** its value, when it did */
  value?: T;
  /** the last error, when it did not */
  error?: unknown;
  /** how many attempts were made */
  attempts: number;
}

/**
 * @since 9.6.0
 * @function
 * @name withRetry
 *
 * @description
 * Run a handler, retrying a retryable failure in memory.
 *
 * A `KafkaError` with `retryable: false` — a decode failure, a validation refusal — stops on the
 * first attempt, because another try would produce the same result. Everything else is retried up to
 * the policy, with exponential backoff capped at `max`.
 *
 * This is deliberately **in-memory**: it does not seek the consumer, so a slow dependency delays one
 * partition while the rest continue. After the last attempt the caller dead-letters and commits, so a
 * poison record never blocks its partition indefinitely.
 *
 * @param policy the configured policy
 * @param handler what to run
 * @param sleep injectable, so a test does not wait
 * @returns the outcome
 */
export async function withRetry<T>(
  policy: RetryPolicy | undefined,
  handler: () => Promise<T>,
  sleep: (ms: number) => Promise<void> = defaultSleep
): Promise<RetryOutcome<T>> {
  const attempts = policy?.attempts ?? DEFAULT_RETRY.attempts;
  const initial = policy?.backoff?.initial ?? DEFAULT_RETRY.backoff.initial;
  const max = policy?.backoff?.max ?? DEFAULT_RETRY.backoff.max;
  const factor = policy?.backoff?.factor ?? DEFAULT_RETRY.backoff.factor;
  let last: unknown;
  for (let attempt = 1; attempt <= Math.max(1, attempts + 1); attempt++) {
    try {
      return {ok: true, value: await handler(), attempts: attempt};
    } catch (error) {
      last = error;
      if (isPermanent(error) || attempt >= Math.max(1, attempts + 1)) {
        return {ok: false, error, attempts: attempt};
      }
      await sleep(Math.min(initial * Math.pow(factor, attempt - 1), max));
    }
  }
  return {ok: false, error: last, attempts: Math.max(1, attempts + 1)};
}

/**
 * @since 9.6.0
 * @function
 * @name isPermanent
 *
 * @description
 * Whether another attempt cannot help.
 *
 * @param error the thrown value
 */
export function isPermanent(error: unknown): boolean {
  return error instanceof KafkaError && error.retryable === false;
}

/**
 * The default backoff.
 * @param ms milliseconds
 */
function defaultSleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}
