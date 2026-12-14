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

interface MemoryJob {
  id: string;
  name: string;
  queue: string;
  data: any;
  opts: QueueJobOptions;
  attemptsMade: number;
  attempts: number;
  state: "waiting" | "active" | "completed" | "failed" | "delayed";
  timestamp: number;
  progress?: unknown;
  returnvalue?: unknown;
  failedReason?: string;
  logs: Array<string>;
  updateProgress(progress: unknown): Promise<void>;
  log(message: string): Promise<void>;
}

interface MemoryWorkerState {
  closed: boolean;
  concurrency: number;
  active: number;
  activeRuns: Set<Promise<void>>;
  errorListeners: Array<(error: Error) => void>;
  processor: BullMQProcessor;
  queue: MemoryQueueState;
}

interface MemoryQueueState {
  name: string;
  nextId: number;
  jobs: Array<MemoryJob>;
  byId: Map<string, MemoryJob>;
  workers: Array<MemoryWorkerState>;
}

/**
 * @since 9.8.0
 * @class
 * @name MemoryQueueTransport
 * @constructor
 *
 * @description
 * A queue transport that lives in one process, for tests and for running a queue application
 * without Redis.
 *
 * It implements the parts of BullMQ this package depends on — add, getJob, counts, retries with
 * `attempts`, `BullMQError` with `retryable: false`, concurrency, progress and job logs — and nothing
 * else. Delays and backoff are not emulated: a retry is scheduled immediately. It is **not** a
 * Redis emulator and jobs do not survive the process.
 *
 * @example
 * const queue = await pipeBullMQ(Application, {transport: new MemoryQueueTransport()});
 */
export class MemoryQueueTransport implements BullMQTransport {
  private readonly queues = new Map<string, MemoryQueueState>();

  /**
   * @since 9.8.0
   * @function
   * @name queue
   *
   * @description
   * The queue seam used to add and inspect jobs.
   *
   * @param name the queue name
   */
  async queue(name: string): Promise<BullMQQueueSeam> {
    const state = this.stateOf(name);
    const transport = this;
    return {
      add: async (jobName: string, data: unknown, opts?: QueueJobOptions): Promise<{id: string}> => {
        return {id: transport.addJob(state, jobName, data, opts ?? {})};
      },
      addBulk: async (jobs: Array<{name: string; data: unknown; opts?: QueueJobOptions}>): Promise<Array<{id: string}>> => {
        return jobs.map(job => ({id: transport.addJob(state, job.name, job.data, job.opts ?? {})}));
      },
      getJob: async (id: string): Promise<BullMQJobSnapshot | undefined> => {
        const job = state.byId.get(id);
        return job === undefined ? undefined : snapshotOf(job);
      },
      counts: async (): Promise<QueueCounts> => countsOf(state),
      close: async (): Promise<void> => undefined
    };
  }

  /**
   * @since 9.8.0
   * @function
   * @name worker
   *
   * @description
   * Start a worker on a queue, immediately pumping any waiting jobs.
   *
   * @param options queue and concurrency
   * @param process the processor
   */
  async worker(options: BullMQWorkerOptions, process: BullMQProcessor): Promise<BullMQWorkerSeam> {
    const state = this.stateOf(options.queue);
    const worker: MemoryWorkerState = {
      closed: false,
      concurrency: Math.max(1, options.concurrency ?? 1),
      active: 0,
      activeRuns: new Set(),
      errorListeners: [],
      processor: process,
      queue: state
    };
    state.workers.push(worker);
    const seam: BullMQWorkerSeam = {
      waitUntilReady: async (): Promise<void> => undefined,
      onError: (listener: (error: Error) => void): void => {
        worker.errorListeners.push(listener);
      },
      close: async (): Promise<void> => {
        if (worker.closed) {
          return;
        }
        worker.closed = true;
        await Promise.all([...worker.activeRuns]);
      }
    };
    this.schedule(state);
    return seam;
  }

  /**
   * @since 9.8.0
   * @function
   * @name disconnect
   *
   * @description
   * Stop every worker; queued jobs keep their state for inspection.
   */
  async disconnect(): Promise<void> {
    for (const state of this.queues.values()) {
      for (const worker of state.workers) {
        worker.closed = true;
      }
      await Promise.all(state.workers.flatMap(worker => [...worker.activeRuns]));
    }
  }

  /**
   * @since 9.8.0
   * @function
   * @name jobs
   *
   * @description
   * Snapshots of every job added, optionally filtered by queue, for assertions in tests.
   *
   * @param queueName optional queue filter
   */
  jobs(queueName?: string): Array<BullMQJobSnapshot> {
    const states = queueName === undefined ?
      [...this.queues.values()] :
      [this.queues.get(queueName)].filter(item => item !== undefined) as Array<MemoryQueueState>;
    return states.flatMap(state => state.jobs.map(snapshotOf));
  }

  /**
   * The state of a queue, created on first use.
   * @param queueName the queue
   */
  private stateOf(queueName: string): MemoryQueueState {
    let state = this.queues.get(queueName);
    if (state === undefined) {
      state = {name: queueName, nextId: 0, jobs: [], byId: new Map(), workers: []};
      this.queues.set(queueName, state);
    }
    return state;
  }

  /**
   * Add a job to a queue state.
   * @param state the queue
   * @param name the job name
   * @param data the payload
   * @param opts the job options
   */
  private addJob(state: MemoryQueueState, name: string, data: any, opts: QueueJobOptions): string {
    const requested = opts.jobId;
    if (requested !== undefined && state.byId.has(requested)) {
      return requested;
    }
    let id = requested;
    if (id === undefined) {
      do {
        id = String(++state.nextId);
      } while (state.byId.has(id));
    }
    const job: MemoryJob = {
      id,
      name,
      queue: state.name,
      data,
      opts: {...opts},
      attemptsMade: 0,
      attempts: Math.max(1, Number(opts.attempts ?? 1) || 1),
      state: "waiting",
      timestamp: Date.now(),
      logs: [],
      updateProgress: async (progress: unknown): Promise<void> => {
        job.progress = progress;
      },
      log: async (message: string): Promise<void> => {
        job.logs.push(message);
      }
    };
    state.jobs.push(job);
    state.byId.set(id, job);
    this.schedule(state);
    return id;
  }

  /**
   * Start waiting jobs on every available worker, up to each worker's concurrency.
   * @param state the queue
   */
  private schedule(state: MemoryQueueState): void {
    for (const worker of state.workers) {
      if (worker.closed) {
        continue;
      }
      while (worker.active < worker.concurrency) {
        const job = state.jobs.find(item => item.state === "waiting");
        if (job === undefined) {
          break;
        }
        job.state = "active";
        worker.active++;
        const run = this.runJob(worker, job).finally(() => {
          worker.active--;
          this.schedule(state);
        });
        worker.activeRuns.add(run);
        run.then(() => worker.activeRuns.delete(run), () => worker.activeRuns.delete(run));
      }
    }
  }

  /**
   * Run one job through the processor and apply its result or failure.
   * @param worker the worker running it
   * @param job the job
   */
  private async runJob(worker: MemoryWorkerState, job: MemoryJob): Promise<void> {
    const seam: BullMQJob = {
      id: job.id,
      name: job.name,
      queue: job.queue,
      data: job.data,
      attempt: job.attemptsMade + 1,
      attempts: job.attempts,
      timestamp: job.timestamp,
      opts: {...job.opts, attempts: job.attempts},
      updateProgress: (progress: unknown) => job.updateProgress(progress),
      log: (message: string) => job.log(message)
    };
    try {
      job.returnvalue = await worker.processor(seam);
      job.attemptsMade += 1;
      job.state = "completed";
    } catch (error) {
      job.attemptsMade += 1;
      job.failedReason = error instanceof Error ? error.message : String(error);
      const unrecoverable = (error instanceof BullMQError && error.retryable === false) ||
        (error !== null && typeof error === "object" && (error as any).name === "UnrecoverableError");
      if (!unrecoverable && job.attemptsMade < job.attempts) {
        job.state = "waiting";
        const delay = Number((job.opts.backoff as any)?.delay ?? 0);
        if (Number.isFinite(delay) && delay > 0) {
          job.state = "delayed";
          const timer = setTimeout(() => {
            if (job.state === "delayed") {
              job.state = "waiting";
              this.schedule(worker.queue);
            }
          }, delay);
          timer.unref?.();
        }
      } else {
        job.state = "failed";
      }
    }
  }

}

/**
 * Snapshot of one memory job.
 * @param job the job
 */
function snapshotOf(job: MemoryJob): BullMQJobSnapshot {
  return {
    id: job.id,
    name: job.name,
    queue: job.queue,
    data: job.data,
    state: job.state,
    attemptsMade: job.attemptsMade,
    ...(job.progress === undefined ? {} : {progress: job.progress}),
    ...(job.returnvalue === undefined ? {} : {returnvalue: job.returnvalue}),
    ...(job.failedReason === undefined ? {} : {failedReason: job.failedReason})
  };
}

/**
 * Count jobs per state.
 * @param state the queue
 */
function countsOf(state: MemoryQueueState): QueueCounts {
  const counts: QueueCounts = {waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0, paused: 0};
  for (const job of state.jobs) {
    counts[job.state] = (counts[job.state] ?? 0) + 1;
  }
  return counts;
}
