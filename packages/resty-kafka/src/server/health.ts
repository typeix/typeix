/**
 * @since 9.6.0
 * @interface
 * @name KafkaPartitionHealth
 *
 * @description
 * What one member knows about one partition it owns.
 */
export interface KafkaPartitionHealth {
  /** the topic */
  topic: string;
  /** the partition */
  partition: number;
  /** the highest offset the broker reported in the last fetch, `null` before the first one */
  highWatermark: string | null;
  /** the last offset this member dispatched, `null` before the first record */
  handledOffset: string | null;
  /** records fetched but not yet dispatched, `0` when it is unknown */
  lag: number;
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaGroupHealth
 *
 * @description
 * The state of one consumer group in this process.
 */
export interface KafkaGroupHealth {
  /** the group id */
  groupId: string;
  /** the topics it subscribed to, after pattern expansion */
  topics: Array<string>;
  /** whether its consumer is still joined */
  running: boolean;
  /** the partitions this member owns */
  partitions: Array<KafkaPartitionHealth>;
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaHealthSnapshot
 *
 * @description
 * A point-in-time view of every group in the process.
 *
 * Lag is per **member**, not per group: a group's total lag is the sum over its instances, and one
 * process can only speak for the partitions it owns. That is why this is data rather than an
 * endpoint — a monitoring system aggregates it, the process cannot.
 */
export interface KafkaHealthSnapshot {
  /** `up` when every group is joined and owns something, `down` otherwise */
  status: "up" | "down";
  /** one entry per `groupId` */
  groups: Array<KafkaGroupHealth>;
  /** epoch milliseconds the snapshot was taken */
  checkedAt: string;
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaHealthSource
 *
 * @description
 * Anything that can report its own state, which is what a group is.
 */
export interface KafkaHealthSource {
  /** the group id */
  readonly groupId: string;
  /** its current state */
  health(): KafkaGroupHealth;
}

/**
 * @since 9.6.0
 * @class
 * @name KafkaHealth
 * @constructor
 *
 * @description
 * Collect the state of the groups of one process.
 *
 * No HTTP endpoint is registered and none should be: lag belongs to the whole group — every member
 * subtracts its own progress from the broker's high watermark — so an endpoint on one instance would
 * report a fraction and look healthy while another member is behind. The snapshot is meant to be
 * scraped and summed.
 *
 * @example
 * const kafka = await pipeKafka(Application);
 * const {status, groups} = kafka.health();
 */
export class KafkaHealth {
  /**
   * @param groups the groups to report on
   */
  constructor(private readonly groups: Array<KafkaHealthSource> = []) {
  }

  /**
   * The current state of every group.
   */
  snapshot(): KafkaHealthSnapshot {
    const groups = this.groups.map(group => group.health());
    return {
      status: groups.length > 0 && groups.every(group => group.running) ? "up" : "down",
      groups,
      checkedAt: String(Date.now())
    };
  }

  /**
   * The snapshot in the shape a readiness probe reads.
   *
   * `status: "up"` maps to `true`; the snapshot stays available so a caller can log why it is not.
   */
  ready(): {ready: boolean; snapshot: KafkaHealthSnapshot} {
    const snapshot = this.snapshot();
    return {ready: snapshot.status === "up", snapshot};
  }
}
