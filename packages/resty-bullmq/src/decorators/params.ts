import {Inject} from "@typeix/di";

/**
 * Token holding the job data.
 */
export const JOB_DATA = "@typeix:bullmq:data";

/**
 * Token holding the job name.
 */
export const JOB_NAME = "@typeix:bullmq:name";

/**
 * Token holding the job id.
 */
export const JOB_ID = "@typeix:bullmq:id";

/**
 * Token holding the queue name.
 */
export const JOB_QUEUE = "@typeix:bullmq:queue";

/**
 * Token holding the current attempt, starting at 1.
 */
export const JOB_ATTEMPT = "@typeix:bullmq:attempt";

/**
 * Token holding the job timestamp, epoch milliseconds.
 */
export const JOB_TIMESTAMP = "@typeix:bullmq:timestamp";

/**
 * Token holding the per-job context.
 */
export const JOB_CONTEXT = "@typeix:bullmq:context";

/**
 * Token holding the failure an `@OnJobError` hook observes.
 */
export const JOB_FAILURE = "@typeix:bullmq:failure";

/**
 * @since 9.8.0
 * @interface
 * @name BullMQJobContext
 *
 * @description
 * The per-job handle a handler acts through.
 *
 * Exposes the identifiers of the job and the two worker operations a processor normally needs:
 * reporting progress and writing a log row.
 */
export interface BullMQJobContext {
  /** the job id */
  id: string;
  /** the job name */
  name: string;
  /** the queue name */
  queue: string;
  /** the current attempt, starting at 1 */
  attempt: number;
  /** how many attempts are allowed in total */
  attempts: number;
  /** epoch milliseconds the job was created */
  timestamp: number;
  /** the job payload */
  data: unknown;
  /** the job options */
  opts: Record<string, any>;
  /**
   * Report progress for this job.
   * @param progress any JSON serialisable value
   */
  updateProgress(progress: unknown): Promise<void>;
  /**
   * Append a log row to the job.
   * @param message the log message
   */
  log(message: string): Promise<void>;
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name JobData
 *
 * @description
 * The job payload, as passed to `QueueProducer.add()`.
 */
export function JobData(): ParameterDecorator {
  return Inject(JOB_DATA);
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name JobName
 *
 * @description
 * The job name, the value declared on `@Job(name)`.
 */
export function JobName(): ParameterDecorator {
  return Inject(JOB_NAME);
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name JobId
 *
 * @description
 * The job id assigned by the queue.
 */
export function JobId(): ParameterDecorator {
  return Inject(JOB_ID);
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name JobQueue
 *
 * @description
 * The queue the job was read from.
 */
export function JobQueue(): ParameterDecorator {
  return Inject(JOB_QUEUE);
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name JobAttempt
 *
 * @description
 * The current attempt, starting at 1.
 */
export function JobAttempt(): ParameterDecorator {
  return Inject(JOB_ATTEMPT);
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name JobTimestamp
 *
 * @description
 * The job creation timestamp, epoch milliseconds.
 */
export function JobTimestamp(): ParameterDecorator {
  return Inject(JOB_TIMESTAMP);
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name JobContext
 *
 * @description
 * The per-job handle: ids, attempt, progress and logging.
 */
export function JobContext(): ParameterDecorator {
  return Inject(JOB_CONTEXT);
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name JobFailure
 *
 * @description
 * The error that ended a job, available on an `@OnJobError()` method.
 */
export function JobFailure(): ParameterDecorator {
  return Inject(JOB_FAILURE);
}
