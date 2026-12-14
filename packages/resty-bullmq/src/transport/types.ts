import type {QueueJobOptions} from "../decorators/configuration";

/**
 * @since 9.8.0
 * @class
 * @name BullMQError
 * @constructor
 *
 * @description
 * An error a job handler or interceptor can throw.
 *
 * A `BullMQError` with `retryable: false` stops the retry loop: the job fails on the current attempt
 * even when `attempts` allows more tries. That is the right shape for a validation refusal or a
 * forbidden job, where every retry sees the same input and fails the same way.
 */
export class BullMQError extends Error {
  /** whether another attempt can succeed; defaults to `true` */
  readonly retryable: boolean;

  /**
   * @param message failure message
   * @param retryable whether BullMQ should retry; defaults to `true`
   */
  constructor(message: string, retryable = true) {
    super(message);
    this.name = "BullMQError";
    this.retryable = retryable;
    Object.setPrototypeOf(this, BullMQError.prototype);
  }
}

/**
 * @since 9.8.0
 * @interface
 * @name BullMQJob
 *
 * @description
 * One job, in the shape the dispatch layer reads.
 *
 * Deliberately independent of BullMQ's `Job`: a custom or in-memory transport can produce the same
 * shape without importing the client.
 */
export interface BullMQJob<Data = any> {
  /** the job id */
  id: string;
  /** the job name */
  name: string;
  /** the queue name */
  queue: string;
  /** the job payload */
  data: Data;
  /** the current attempt, starting at 1 */
  attempt: number;
  /** how many attempts are allowed in total */
  attempts: number;
  /** epoch milliseconds the job was created */
  timestamp: number;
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
 * @interface
 * @name BullMQJobSnapshot
 *
 * @description
 * A point-in-time view of one job.
 */
export interface BullMQJobSnapshot {
  /** the job id */
  id: string;
  /** the job name */
  name: string;
  /** the queue name */
  queue: string;
  /** the job payload */
  data: any;
  /** the job state */
  state: string;
  /** how many attempts have run */
  attemptsMade: number;
  /** progress reported by the handler */
  progress?: unknown;
  /** return value of a completed job */
  returnvalue?: unknown;
  /** failure reason of a failed job */
  failedReason?: string;
}

/**
 * @since 9.8.0
 * @interface
 * @name QueueCounts
 *
 * @description
 * Number of jobs per state in one queue.
 */
export interface QueueCounts {
  [key: string]: number | undefined;
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
  paused?: number;
}

/**
 * @since 9.8.0
 * @interface
 * @name BullMQQueueSeam
 *
 * @description
 * The queue surface this package needs to enqueue and inspect jobs.
 */
export interface BullMQQueueSeam {
  /** add one job and return its id */
  add(name: string, data: unknown, opts?: QueueJobOptions): Promise<{id: string}>;
  /** add several jobs at once, when the transport supports it */
  addBulk?(jobs: Array<{name: string; data: unknown; opts?: QueueJobOptions}>): Promise<Array<{id: string}>>;
  /** read one job by id, `undefined` when it does not exist */
  getJob(id: string): Promise<BullMQJobSnapshot | undefined>;
  /** job counts per state */
  counts(): Promise<QueueCounts>;
  /** close the queue connection */
  close(): Promise<void>;
}

/**
 * @since 9.8.0
 * @interface
 * @name BullMQWorkerOptions
 *
 * @description
 * How a worker of one queue runs.
 */
export interface BullMQWorkerOptions {
  /** the queue name */
  queue: string;
  /** how many jobs the worker may run at once, defaults to 1 */
  concurrency?: number;
}

/**
 * @since 9.8.0
 * @type
 * @name BullMQProcessor
 *
 * @description
 * The function a worker calls for one job. A throw fails the job and lets BullMQ retry it.
 */
export type BullMQProcessor = (job: BullMQJob) => Promise<unknown>;

/**
 * @since 9.8.0
 * @interface
 * @name BullMQWorkerSeam
 *
 * @description
 * The worker surface this package needs to consume jobs.
 */
export interface BullMQWorkerSeam {
  /** resolve when the worker is ready to fetch jobs, when the client exposes it */
  waitUntilReady?(): Promise<void>;
  /** observe worker-level errors such as a lost Redis connection */
  onError(listener: (error: Error) => void): void;
  /** stop fetching and wait for in-flight jobs */
  close(): Promise<void>;
}

/**
 * @since 9.8.0
 * @interface
 * @name BullMQTransport
 *
 * @description
 * The client seam of the package.
 *
 * `BullMQJsTransport` implements it over `bullmq`; `MemoryQueueTransport` implements it in-process
 * for tests. The worker wiring, dispatch and DI scoping speak only this interface.
 */
export interface BullMQTransport {
  /** the queue used to add and inspect jobs */
  queue(name: string): Promise<BullMQQueueSeam>;
  /** start a worker on a queue */
  worker(options: BullMQWorkerOptions, process: BullMQProcessor): Promise<BullMQWorkerSeam>;
  /** close every queue and worker opened by the transport */
  disconnect(): Promise<void>;
}
