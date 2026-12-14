import {createMethodDecorator} from "@typeix/resty";

/**
 * @since 9.8.0
 * @interface
 * @name BullMQHandlerMetadata
 *
 * @description
 * What a `@Job` handler records.
 */
export interface BullMQHandlerMetadata {
  /** the job name, or `"*"` for a catch-all */
  name: string;
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name Job
 *
 * @description
 * Handle jobs with the given name.
 *
 * `"*"` is a catch-all for a queue: it receives any job name that has no exact handler on the same
 * queue. A controller may declare at most one exact handler per name and one catch-all.
 *
 * @param name the job name, or `"*"`
 *
 * @example
 * \@Job("send-email")
 * async send(\@JobData() payload: {to: string; subject: string}): Promise<void> {}
 */
export function Job(name: string): MethodDecorator {
  if (typeof name !== "string" || name === "") {
    throw new Error("@Job: a job name is required, e.g. @Job(\"send-email\") or @Job(\"*\")");
  }
  return createMethodDecorator(Job, {name} as BullMQHandlerMetadata);
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name OnJobError
 *
 * @description
 * Observe a job that ended in failure.
 *
 * Runs once when the last allowed attempt failed or when the handler threw a `BullMQError` with
 * `retryable: false`, not on intermediate retries. A throw from the hook is logged and swallowed.
 */
export function OnJobError(): MethodDecorator {
  return createMethodDecorator(OnJobError, {});
}
