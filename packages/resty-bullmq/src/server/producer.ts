import {Injectable} from "@typeix/di";
import type {QueueJobOptions} from "../decorators/configuration";
import {
  BullMQError,
  BullMQJobSnapshot,
  BullMQQueueSeam,
  BullMQTransport,
  QueueCounts
} from "../transport/types";

/**
 * @since 9.8.0
 * @interface
 * @name EnqueuedJob
 *
 * @description
 * What adding a job returns: the identifiers the caller needs to track it.
 */
export interface EnqueuedJob {
  /** the job id */
  id: string;
  /** the queue it was added to */
  queue: string;
  /** its job name */
  name: string;
}

/**
 * @since 9.8.0
 * @interface
 * @name BulkJob
 *
 * @description
 * One entry of `QueueProducer.addBulk()`.
 */
export interface BulkJob {
  /** the job name */
  name: string;
  /** the payload, defaults to `{}` */
  data?: unknown;
  /** per-job options, merged over the producer defaults */
  opts?: QueueJobOptions;
}

/**
 * @since 9.8.0
 * @class
 * @name QueueProducer
 * @constructor
 *
 * @description
 * The injectable producer.
 *
 * `pipeBullMQ` attaches the transport before the application starts and publishes the producer on
 * the shared injector, so a provider in any module just declares
 * `constructor(private readonly queue: QueueProducer)` and enqueues. The producer is process wide:
 * it shares one connection per queue with the workers.
 *
 * @example
 * \@Injectable()
 * class Orders {
 *   constructor(private readonly queue: QueueProducer) {}
 *
 *   async created(order: OrderCreated): Promise<void> {
 *     await this.queue.add("emails", "send-email", {to: order.email, orderId: order.id}, {attempts: 3});
 *   }
 * }
 */
@Injectable()
export class QueueProducer {
  private transport?: BullMQTransport;
  private defaults: QueueJobOptions = {};

  /**
   * Attach the transport the pipe built.
   * @param transport the transport
   * @param defaults default job options from the configuration
   */
  attach(transport: BullMQTransport, defaults: QueueJobOptions = {}): this {
    this.transport = transport;
    this.defaults = {...defaults};
    return this;
  }

  /**
   * Detach the transport, called when the pipe stops.
   */
  detach(): void {
    this.transport = undefined;
    this.defaults = {};
  }

  /**
   * Add one job.
   *
   * @param queue destination queue
   * @param name job name, matched by `@Job(name)`
   * @param data payload; defaults to `{}`
   * @param options per-job options merged over the configured `defaultJobOptions`
   * @throws BullMQError when used before the pipe attached a transport, or a name is missing
   */
  async add(queue: string, name: string, data: unknown = {}, options: QueueJobOptions = {}): Promise<EnqueuedJob> {
    const seam = await this.queueOf(queue);
    this.assertName(name);
    const created = await seam.add(name, data, {...this.defaults, ...options});
    return {id: created.id, queue, name};
  }

  /**
   * Add several jobs to one queue.
   *
   * @param queue destination queue
   * @param jobs entries to add
   */
  async addBulk(queue: string, jobs: Array<BulkJob>): Promise<Array<EnqueuedJob>> {
    const seam = await this.queueOf(queue);
    const merged = jobs.map(job => {
      this.assertName(job.name);
      return {
        name: job.name,
        data: job.data ?? {},
        opts: {...this.defaults, ...(job.opts ?? {})}
      };
    });
    if (typeof seam.addBulk === "function") {
      const created = await seam.addBulk(merged);
      return created.map((item, index) => ({id: item.id, queue, name: merged[index].name}));
    }
    const result: Array<EnqueuedJob> = [];
    for (const item of merged) {
      const created = await seam.add(item.name, item.data, item.opts);
      result.push({id: created.id, queue, name: item.name});
    }
    return result;
  }

  /**
   * Read one job, `undefined` when it does not exist.
   * @param queue the queue
   * @param id the job id
   */
  async getJob(queue: string, id: string): Promise<BullMQJobSnapshot | undefined> {
    return (await this.queueOf(queue)).getJob(id);
  }

  /**
   * Job counts per state for one queue.
   * @param queue the queue
   */
  async counts(queue: string): Promise<QueueCounts> {
    return (await this.queueOf(queue)).counts();
  }

  /**
   * The queue seam, refusing use before the pipe attached a transport.
   * @param queue the queue
   */
  private async queueOf(queue: string): Promise<BullMQQueueSeam> {
    if (typeof queue !== "string" || queue === "") {
      throw new BullMQError("QueueProducer: a queue name is required", false);
    }
    if (this.transport === undefined) {
      throw new BullMQError(
        `QueueProducer cannot use queue "${queue}": no transport is attached, which means pipeBullMQ never ran`,
        false
      );
    }
    return await this.transport.queue(queue);
  }

  /**
   * Refuse an empty job name before it reaches the queue.
   * @param name the job name
   */
  private assertName(name: string): void {
    if (typeof name !== "string" || name === "") {
      throw new BullMQError("QueueProducer: a job name is required", false);
    }
  }
}
