import type {QueueJobOptions} from "../decorators/configuration";
import {
  BullMQError,
  BullMQJob,
  BullMQJobSnapshot,
  BullMQProcessor,
  BullMQQueueSeam,
  BullMQTransport,
  BullMQWorkerOptions,
  BullMQWorkerSeam,
  QueueCounts
} from "./types";

/**
 * @since 9.8.0
 * @interface
 * @name BullMQJsTransportConfig
 *
 * @description
 * What {@link BullMQJsTransport} passes to the client.
 */
export interface BullMQJsTransportConfig {
  /** connection options, URL or Redis client */
  connection?: any;
  /** key prefix shared by queues and workers */
  prefix?: string;
  /** default job options used when adding a job without them */
  defaultJobOptions?: QueueJobOptions;
}

/**
 * @since 9.8.0
 * @interface
 * @name BullMQJsClient
 *
 * @description
 * The part of the `bullmq` module the transport uses. Injectable so the mapping can be verified
 * without a Redis server.
 */
export interface BullMQJsClient {
  Queue: any;
  Worker: any;
  UnrecoverableError?: any;
}

/**
 * @since 9.8.0
 * @class
 * @name BullMQJsTransport
 * @constructor
 *
 * @description
 * The client seam implemented over `bullmq`.
 *
 * This is the only file that loads `bullmq`, which is what makes the seam worth having: the worker
 * wiring, dispatch and the DI scoping speak {@link BullMQTransport}, so swapping the client or
 * running against the in-memory transport touches nothing else.
 *
 * @example
 * const queue = await pipeBullMQ(Application, {
 *   connection: {host: "localhost", port: 6379}
 * });
 */
export class BullMQJsTransport implements BullMQTransport {
  private loaded?: BullMQJsClient;
  private readonly queues = new Map<string, Promise<BullMQQueueSeam>>();
  private readonly workerClosers: Array<() => Promise<void>> = [];

  /**
   * @param config connection and prefix
   * @param client a client module, when a caller already loaded or fakes one
   */
  constructor(readonly config: BullMQJsTransportConfig = {}, private readonly injected?: BullMQJsClient) {
  }

  /**
   * The `bullmq` module, loaded on first use.
   */
  private get client(): BullMQJsClient {
    if (this.injected !== undefined) {
      return this.injected;
    }
    if (this.loaded === undefined) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        this.loaded = require("bullmq") as BullMQJsClient;
      } catch {
        throw new Error("@typeix/resty-bullmq: bullmq is not installed, run npm install bullmq");
      }
    }
    return this.loaded;
  }

  async queue(name: string): Promise<BullMQQueueSeam> {
    const existing = this.queues.get(name);
    if (existing !== undefined) {
      return existing;
    }
    const created = this.createQueue(name);
    this.queues.set(name, created);
    return created;
  }

  async worker(options: BullMQWorkerOptions, process: BullMQProcessor): Promise<BullMQWorkerSeam> {
    const QueueWorker = this.client.Worker;
    const client = this.client;
    const wrapped = async (job: any): Promise<unknown> => {
      try {
        return await process(jobToSeam(job, options.queue));
      } catch (error) {
        const Unrecoverable = client.UnrecoverableError;
        if (isUnrecoverable(error) && typeof Unrecoverable === "function") {
          const wrappedError = new Unrecoverable(errorMessage(error));
          (wrappedError as any).cause = error;
          throw wrappedError;
        }
        throw error;
      }
    };
    const worker = new QueueWorker(options.queue, wrapped, {
      connection: this.config.connection,
      prefix: this.config.prefix,
      concurrency: Math.max(1, options.concurrency ?? 1)
    });
    const listeners: Array<(error: Error) => void> = [];
    /**
     * Always attached: an `error` event on a Node EventEmitter with no listener throws, and a lost
     * Redis connection must be observable, not fatal before `onError` is registered.
     */
    worker.on("error", (error: Error) => {
      for (const listener of listeners) {
        try {
          listener(error);
        } catch {
          /** a failing listener must not stop the worker */
        }
      }
    });
    let closed = false;
    let seam: BullMQWorkerSeam;
    const close = async (): Promise<void> => {
      if (closed) {
        return;
      }
      closed = true;
      await worker.close();
    };
    seam = {
      waitUntilReady: async (): Promise<void> => {
        if (typeof worker.waitUntilReady === "function") {
          await worker.waitUntilReady();
        }
      },
      onError: (listener: (error: Error) => void): void => {
        listeners.push(listener);
      },
      close
    };
    this.workerClosers.push(close);
    return seam;
  }

  async disconnect(): Promise<void> {
    const closers = this.workerClosers.splice(0);
    const queues = [...this.queues.values()];
    this.queues.clear();
    await Promise.all([...closers.map(close => close()), ...queues.map(queue => queue.then(seam => seam.close()))]);
  }

  /**
   * Create and wrap a BullMQ Queue.
   * @param name the queue name
   */
  private async createQueue(name: string): Promise<BullMQQueueSeam> {
    const Queue = this.client.Queue;
    const queue = new Queue(name, {
      connection: this.config.connection,
      prefix: this.config.prefix,
      defaultJobOptions: this.config.defaultJobOptions
    });
    let closed = false;
    const close = async (): Promise<void> => {
      if (closed) {
        return;
      }
      closed = true;
      if (typeof queue.close === "function") {
        await queue.close();
      }
    };
    return {
      add: async (jobName: string, data: unknown, opts?: QueueJobOptions): Promise<{id: string}> => {
        const job = await queue.add(jobName, data, opts);
        return {id: String(job?.id ?? "")};
      },
      addBulk: async (jobs: Array<{name: string; data: unknown; opts?: QueueJobOptions}>): Promise<Array<{id: string}>> => {
        if (typeof queue.addBulk !== "function") {
          const result: Array<{id: string}> = [];
          for (const item of jobs) {
            const job = await queue.add(item.name, item.data, item.opts);
            result.push({id: String(job?.id ?? "")});
          }
          return result;
        }
        const created = await queue.addBulk(jobs.map(item => ({
          name: item.name,
          data: item.data,
          opts: item.opts
        })));
        return created.map((job: any) => ({id: String(job?.id ?? "")}));
      },
      getJob: async (id: string): Promise<BullMQJobSnapshot | undefined> => {
        const job = await queue.getJob(id);
        if (job === null || job === undefined) {
          return undefined;
        }
        const state = typeof job.getState === "function" ? await job.getState() : "unknown";
        return snapshotOf(job, name, state);
      },
      counts: async (): Promise<QueueCounts> => {
        const counts = await queue.getJobCounts();
        return counts as QueueCounts;
      },
      close
    };
  }
}

/**
 * Whether an error must not be retried.
 * @param error the thrown value
 */
function isUnrecoverable(error: unknown): boolean {
  return (error instanceof BullMQError && error.retryable === false) ||
    (error !== null && typeof error === "object" && (error as any).name === "UnrecoverableError");
}

/**
 * The message of a thrown value.
 * @param error the thrown value
 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Map a BullMQ Job onto the seam shape.
 * @param job the BullMQ job
 * @param queueName the queue name
 */
export function jobToSeam(job: any, queueName: string): BullMQJob {
  const attempts = Math.max(1, Number(job?.opts?.attempts ?? 1) || 1);
  return {
    id: String(job?.id ?? ""),
    name: String(job?.name ?? ""),
    queue: String(job?.queueName ?? queueName),
    data: job?.data,
    attempt: Math.max(1, Number(job?.attemptsMade ?? 0) + 1),
    attempts,
    timestamp: Number(job?.timestamp ?? Date.now()),
    opts: {...(job?.opts ?? {}), attempts},
    updateProgress: async (progress: unknown): Promise<void> => {
      await job?.updateProgress?.(progress);
    },
    log: async (message: string): Promise<void> => {
      await job?.log?.(message);
    }
  };
}

/**
 * Snapshot a BullMQ Job.
 * @param job the BullMQ job
 * @param queueName the queue name
 * @param state the resolved state
 */
export function snapshotOf(job: any, queueName: string, state: string): BullMQJobSnapshot {
  return {
    id: String(job?.id ?? ""),
    name: String(job?.name ?? ""),
    queue: String(job?.queueName ?? queueName),
    data: job?.data,
    state,
    attemptsMade: Number(job?.attemptsMade ?? 0),
    ...(job?.progress === undefined ? {} : {progress: job.progress}),
    ...(job?.returnvalue === undefined ? {} : {returnvalue: job.returnvalue}),
    ...(job?.failedReason === undefined ? {} : {failedReason: job.failedReason})
  };
}
