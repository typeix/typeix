import {Injectable, IProvider} from "@typeix/di";
import type {BullMQInterceptor} from "../server/interceptors";

/**
 * @since 9.8.0
 * @type
 * @name BullMQScope
 *
 * @description
 * How long a controller instance lives.
 *
 * - `"job"` — a fresh child injector per job. The default, and the one that gives a job the same
 *   isolation an HTTP request has: a tenant or request context provider cannot leak between jobs.
 * - `"worker"` — one instance per worker of the queue, built on the first job and destroyed on stop.
 * - `"singleton"` — one instance for the process.
 */
export type BullMQScope = "job" | "worker" | "singleton";

/**
 * @since 9.8.0
 * @interface
 * @name BullMQControllerOptions
 *
 * @description
 * Configuration for one `@BullMQController`.
 */
export interface BullMQControllerOptions {
  /** the queue this controller consumes, required */
  queue: string;
  /** providers built in the child injector next to the controller */
  providers?: Array<IProvider | Function>;
  /** interceptor applied to every job of this controller */
  interceptors?: Array<BullMQInterceptor>;
  /** instance lifetime, defaults to `"job"` */
  scope?: BullMQScope;
  /**
   * BullMQ worker concurrency for this queue. Controllers sharing a queue must agree on the value;
   * defaults to the configuration's `concurrency`, then `1`.
   */
  concurrency?: number;
}

/**
 * Metadata key the controller decorator publishes under.
 */
export const BULLMQ_CONTROLLER = "@typeix:bullmq:controller";

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name BullMQController
 *
 * @description
 * Declare a BullMQ queue controller.
 *
 * The class is listed in `@RootModule({controllers})` like any other controller, and `pipeBullMQ`
 * starts one worker per queue. A child injector is created per **job** by default, so `@Inject()`,
 * `IAfterConstruct` and job-scoped providers behave as they do for an HTTP request.
 *
 * @param options the queue and controller settings
 * @returns `ClassDecorator`
 * @throws Error when `queue` is missing, or `scope` / `concurrency` is invalid
 *
 * @example
 * \@BullMQController({queue: "emails"})
 * class EmailsController {
 *   \@Job("send-email")
 *   async send(\@JobData() payload: {to: string; subject: string}): Promise<void> {
 *     await this.mailer.send(payload.to, payload.subject);
 *   }
 * }
 */
export function BullMQController(options: BullMQControllerOptions): ClassDecorator {
  if (options === null || typeof options !== "object" || typeof options.queue !== "string" || options.queue === "") {
    throw new Error("@BullMQController: queue is required, e.g. {queue: \"emails\"}");
  }
  if (options.scope !== undefined && options.scope !== "job" && options.scope !== "worker" && options.scope !== "singleton") {
    throw new Error(`@BullMQController: scope must be "job", "worker" or "singleton", received "${options.scope}"`);
  }
  if (options.concurrency !== undefined && (!Number.isInteger(options.concurrency) || options.concurrency <= 0)) {
    throw new Error(`@BullMQController: concurrency must be a positive integer, received ${options.concurrency}`);
  }
  return (target: Function): void => {
    Reflect.defineMetadata(BULLMQ_CONTROLLER, {
      queue: options.queue,
      providers: options.providers ?? [],
      interceptors: options.interceptors ?? [],
      scope: options.scope ?? "job",
      concurrency: options.concurrency
    }, target);
    /** the injector has to be able to build the class */
    Injectable()(target);
  };
}

/**
 * @since 9.8.0
 * @function
 * @name bullmqControllerOf
 *
 * @description
 * The controller metadata of a class, when it has one.
 *
 * @param target the class
 */
export function bullmqControllerOf(target: Function): BullMQControllerOptions | undefined {
  return Reflect.getMetadata(BULLMQ_CONTROLLER, target) as BullMQControllerOptions | undefined;
}
