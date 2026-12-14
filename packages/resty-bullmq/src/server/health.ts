/**
 * @since 9.8.0
 * @interface
 * @name BullMQQueueHealth
 *
 * @description
 * The state of one queue worker in this process.
 */
export interface BullMQQueueHealth {
  /** the queue name */
  queue: string;
  /** whether its worker is started and not stopped */
  running: boolean;
  /** the job names handled by the controllers of this queue */
  handlers: Array<string>;
  /** the worker concurrency */
  concurrency: number;
}

/**
 * @since 9.8.0
 * @interface
 * @name BullMQHealthSnapshot
 *
 * @description
 * A point-in-time view of every queue worker in the process.
 */
export interface BullMQHealthSnapshot {
  /** `up` when every queue worker is running, `down` otherwise */
  status: "up" | "down";
  /** one entry per queue */
  queues: Array<BullMQQueueHealth>;
  /** epoch milliseconds the snapshot was taken */
  checkedAt: string;
}

/**
 * @since 9.8.0
 * @interface
 * @name BullMQHealthSource
 *
 * @description
 * Anything that can report its own state, which is what a queue worker is.
 */
export interface BullMQHealthSource {
  /** the queue name */
  readonly queue: string;
  /** its current state */
  health(): BullMQQueueHealth;
}

/**
 * @since 9.8.0
 * @class
 * @name BullMQHealth
 * @constructor
 *
 * @description
 * Collect the state of the queue workers of one process.
 *
 * @example
 * const queue = await pipeBullMQ(Application);
 * const {status, queues} = queue.health();
 */
export class BullMQHealth {
  /**
   * @param queues the workers to report on
   */
  constructor(private readonly queues: Array<BullMQHealthSource> = []) {
  }

  /**
   * The current state of every queue worker.
   */
  snapshot(): BullMQHealthSnapshot {
    const queues = this.queues.map(worker => worker.health());
    return {
      status: queues.length > 0 && queues.every(item => item.running) ? "up" : "down",
      queues,
      checkedAt: String(Date.now())
    };
  }

  /**
   * The snapshot in the shape a readiness probe reads.
   *
   * `status: "up"` maps to `true`; the snapshot stays available so a caller can log why it is not.
   */
  ready(): {ready: boolean; snapshot: BullMQHealthSnapshot} {
    const snapshot = this.snapshot();
    return {ready: snapshot.status === "up", snapshot};
  }
}
