import {BullMQJob} from "../transport/types";

/**
 * @since 9.8.0
 * @interface
 * @name BullMQInterceptorContext
 *
 * @description
 * What an interceptor sees of one job.
 */
export interface BullMQInterceptorContext {
  /** the queue as a path: `/emails`, so path rules apply the same way as for a route */
  path: string;
  /** the queue name */
  queue: string;
  /** the job name */
  jobName: string;
  /** the job id */
  jobId: string;
  /** the current attempt, starting at 1 */
  attempt: number;
  /** the job payload */
  data: any;
}

/**
 * @since 9.8.0
 * @interface
 * @name BullMQInterceptor
 *
 * @description
 * Observe or refuse one job.
 *
 * The shape is `@typeix/resty`'s: a context, and a `next` that runs the rest of the chain. Throwing
 * refuses the job; a refusal that cannot succeed on retry belongs in a `BullMQError` with
 * `retryable: false` so the job fails without burning the remaining attempts.
 */
export interface BullMQInterceptor {
  /**
   * @param context the job
   * @param next the rest of the chain
   */
  intercept(context: BullMQInterceptorContext, next: () => Promise<unknown>): Promise<unknown>;
}

/**
 * @since 9.8.0
 * @function
 * @name interceptorContextOf
 *
 * @description
 * The context an interceptor is given.
 *
 * @param job the job
 */
export function interceptorContextOf(job: BullMQJob): BullMQInterceptorContext {
  return {
    path: `/${job.queue}`,
    queue: job.queue,
    jobName: job.name,
    jobId: job.id,
    attempt: job.attempt,
    data: job.data
  };
}

/**
 * @since 9.8.0
 * @function
 * @name applyInterceptors
 *
 * @description
 * Run the chain, outermost first, and return the handler's value through it.
 *
 * Application wide interceptors come before a controller's own, the same order the other transports
 * use.
 *
 * @param interceptors the chain
 * @param context the job
 * @param next the handler
 */
export async function applyInterceptors(
  interceptors: Array<BullMQInterceptor>,
  context: BullMQInterceptorContext,
  next: () => Promise<unknown>
): Promise<unknown> {
  const chain = [...interceptors];
  const step = async (index: number): Promise<unknown> => {
    const interceptor = chain[index];
    if (interceptor === undefined) {
      return await next();
    }
    return await interceptor.intercept(context, () => step(index + 1));
  };
  return await step(0);
}
