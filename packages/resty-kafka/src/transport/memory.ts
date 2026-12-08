import {
  GroupAssignment,
  KafkaBatch,
  KafkaConsumerSeam,
  KafkaError,
  KafkaMessage,
  KafkaProducerSeam,
  KafkaTransport,
  TopicPartitionOffset
} from "./types";

/**
 * @since 9.6.0
 * @interface
 * @name MemoryBrokerOptions
 *
 * @description
 * Bounds for the in-memory broker.
 */
export interface MemoryBrokerOptions {
  /** partitions per topic, defaults to 1 */
  partitions?: number;
}

interface StoredMessage {
  partition: number;
  offset: bigint;
  key: Buffer | null;
  value: Buffer | null;
  headers: Record<string, Buffer | string>;
  timestamp: string;
}

/**
 * @since 9.6.0
 * @class
 * @name MemoryBroker
 * @constructor
 *
 * @description
 * A broker that lives in one process, for tests and for the in-memory transport.
 *
 * It implements the parts of Kafka this package depends on — per-topic partitions, offset order, a
 * consumer group that shares partitions, and assignment notifications — and nothing else. Its
 * purpose is to make the group wiring and the dispatch testable without docker; it is **not** a
 * Kafka emulator and should never be used outside a test.
 *
 * A message is routed to a partition by its key, the same rule a real broker uses, so ordering by
 * key is testable.
 */
export class MemoryBroker {
  private readonly topics = new Map<string, Array<Array<StoredMessage>>>();
  private readonly groups = new Map<string, Array<MemoryConsumer>>();
  private readonly watchers = new Map<string, Set<MemoryConsumer>>();
  private readonly partitions: number;

  /**
   * @param options partitions per topic
   */
  constructor(options: MemoryBrokerOptions = {}) {
    this.partitions = Math.max(1, options.partitions ?? 1);
  }

  /** every topic known to the broker */
  get topicNames(): Array<string> {
    return [...this.topics.keys()];
  }

  /**
   * Create a topic, idempotently.
   * @param topic the topic name
   */
  createTopic(topic: string): void {
    if (this.topics.has(topic)) {
      return;
    }
    this.topics.set(topic, Array.from({length: this.partitions}, () => []));
  }

  /**
   * Append a record, returning the partition and offset it landed on.
   * @param topic destination
   * @param value payload
   * @param options key and explicit partition
   */
  append(
    topic: string,
    value: Buffer | null,
    options: {key?: Buffer; headers?: Record<string, string>; partition?: number} = {}
  ): {partition: number; offset: string} {
    this.createTopic(topic);
    const partitions = this.topics.get(topic) as Array<Array<StoredMessage>>;
    const partition = options.partition ?? this.partitionFor(partitions.length, options.key);
    const log = partitions[partition];
    const offset = BigInt(String(log.length));
    log.push({
      partition,
      offset,
      key: options.key ?? null,
      value,
      headers: options.headers ?? {},
      timestamp: String(Date.now())
    });
    /** any consumer of this topic may have new work */
    this.wake(topic);
    return {partition, offset: offset.toString()};
  }

  /**
   * All records of a topic partition, for assertions.
   * @param topic the topic
   * @param partition the partition, defaults to all
   */
  records(topic: string, partition?: number): Array<{partition: number; offset: string; value: string | null; key: string | null}> {
    const partitions = this.topics.get(topic) ?? [];
    return partitions
      .flatMap((log, index) => log.map(item => ({index, item})))
      .filter(entry => partition === undefined || entry.index === partition)
      .map(entry => ({
        partition: entry.item.partition,
        offset: entry.item.offset.toString(),
        key: entry.item.key === null ? null : entry.item.key.toString("utf8"),
        value: entry.item.value === null ? null : entry.item.value.toString("utf8")
      }));
  }

  /**
   * A transport over this broker.
   */
  transport(): KafkaTransport {
    return new MemoryTransport(this);
  }

  /**
   * @internal - a consumer registers itself so `append` can wake it.
   * @param topic the topic
   * @param consumer the consumer
   */
  register(topic: string, consumer: MemoryConsumer): void {
    this.createTopic(topic);
    const watchers = this.watchers.get(topic);
    if (watchers === undefined) {
      this.watchers.set(topic, new Set([consumer]));
      return;
    }
    watchers.add(consumer);
  }

  /**
   * @internal - round-robin one partition per consumer, which is what a real group does.
   * @param groupId the group
   * @param consumer the consumer joining
   * @param topics topics it subscribed to
   */
  join(groupId: string, consumer: MemoryConsumer, topics: Array<string>): GroupAssignment {
    const members = this.groups.get(groupId) ?? [];
    if (!members.includes(consumer)) {
      members.push(consumer);
    }
    this.groups.set(groupId, members);
    const assignment = this.assign(members, topics);
    /** everyone in the group is told the new shape, as a real rebalance does */
    for (const member of members) {
      member.assign(assignment.get(member) as GroupAssignment);
    }
    return assignment.get(consumer) as GroupAssignment;
  }

  /**
   * @internal - remove a consumer and reassign.
   * @param groupId the group
   * @param consumer the consumer leaving
   */
  leave(groupId: string, consumer: MemoryConsumer): void {
    const members = (this.groups.get(groupId) ?? []).filter(item => item !== consumer);
    this.groups.set(groupId, members);
    const assignment = this.assign(members, consumer.topics());
    for (const member of members) {
      member.assign(assignment.get(member) as GroupAssignment);
    }
  }

  /**
   * @internal - records for one topic partition from an offset.
   * @param topic the topic
   * @param partition the partition
   * @param from the first offset to return
   */
  read(topic: string, partition: number, from: bigint): Array<StoredMessage> {
    const log = (this.topics.get(topic) ?? [])[partition] ?? [];
    return log.filter(item => item.offset >= from);
  }

  /**
   * Wake the consumers of a topic.
   * @param topic the topic that changed
   */
  private wake(topic: string): void {
    for (const consumer of this.watchers.get(topic) ?? []) {
      consumer.wake();
    }
  }

  /**
   * Partition a message by key, so the same key always lands on the same partition.
   * @param count partitions in the topic
   * @param key the message key
   */
  private partitionFor(count: number, key?: Buffer): number {
    if (key === undefined || key.length === 0) {
      return 0;
    }
    let hash = 0;
    for (const byte of key) {
      hash = (hash * 31 + byte) % 1_000_003;
    }
    return hash % count;
  }

  /**
   * Even distribution of partitions across members, topic by topic.
   * @param members the group
   * @param topics its topics
   */
  private assign(members: Array<MemoryConsumer>, topics: Array<string>): Map<MemoryConsumer, GroupAssignment> {
    const result = new Map<MemoryConsumer, GroupAssignment>();
    for (const member of members) {
      result.set(member, {});
    }
    if (members.length === 0) {
      return result;
    }
    for (const topic of topics) {
      const count = (this.topics.get(topic) ?? []).length;
      for (let partition = 0; partition < count; partition++) {
        const owner = members[partition % members.length];
        const current = result.get(owner) as GroupAssignment;
        current[topic] = [...(current[topic] ?? []), partition];
      }
    }
    return result;
  }
}

/**
 * One consumer in the in-memory broker.
 */
class MemoryConsumer implements KafkaConsumerSeam {
  private assignment: GroupAssignment = {};
  private subscribed: Array<string> = [];
  private offsets = new Map<string, bigint>();
  /**
   * The fetch cursor: how far this consumer has read.
   *
   * Not the same as the committed offset, and deliberately so — kafkajs keeps `resolvedOffsets` apart
   * from `committedOffsets`. It is seeded from the committed offset the first time a partition is
   * read, and after that only `resolveOffset` moves it. Committing does **not** move it, which is why
   * a consumer that commits without resolving re-fetches the same records forever while looking
   * healthy (lag 0, no errors, committed offset advancing).
   */
  private delivered = new Map<string, bigint>();
  private assignListener?: (assignment: GroupAssignment) => void;
  private revokeListener?: () => void;
  private crashListener?: (error: Error) => void;
  private runOptions?: (batch: KafkaBatch) => Promise<void>;
  /** whether the client resolves each batch itself, as kafkajs does by default */
  private autoResolve = true;
  private running = false;
  private closed = false;
  private paused = new Set<string>();
  /** a pass is in flight, so a wake has to wait for it instead of starting a second */
  private draining = false;
  private pendingDrain = false;

  constructor(
    private readonly broker: MemoryBroker,
    private readonly groupId: string,
    private readonly options: {fromBeginning?: boolean}
  ) {
  }

  /** topics this consumer subscribed to, for reassignment */
  topics(): Array<string> {
    return this.subscribed;
  }

  async subscribe(topics: Array<string>): Promise<void> {
    this.subscribed = topics;
    for (const topic of topics) {
      this.broker.register(topic, this);
    }
  }

  async run(options: {
    autoCommit: boolean;
    eachBatch: (batch: KafkaBatch) => Promise<void>;
    eachBatchAutoResolve: boolean;
  }): Promise<void> {
    this.runOptions = options.eachBatch;
    this.autoResolve = options.eachBatchAutoResolve;
    this.running = true;
    this.broker.join(this.groupId, this, this.subscribed);
    /** drain whatever is already there, then wait for appends */
    await this.drain();
  }

  pause(partitions: Array<{topic: string; partitions?: Array<number>}>): () => void {
    for (const entry of partitions) {
      for (const partition of entry.partitions ?? []) {
        this.paused.add(`${entry.topic}/${partition}`);
      }
    }
    return () => {
      for (const entry of partitions) {
        for (const partition of entry.partitions ?? []) {
          this.paused.delete(`${entry.topic}/${partition}`);
        }
      }
    };
  }

  async commitOffsets(offsets: Array<TopicPartitionOffset>): Promise<void> {
    for (const entry of offsets) {
      this.offsets.set(`${entry.topic}/${entry.partition}`, BigInt(entry.offset));
    }
  }

  seek(offsets: Array<TopicPartitionOffset>): void {
    /** the next drain starts here, so delivery has to move with the commit point */
    for (const entry of offsets) {
      const key = `${entry.topic}/${entry.partition}`;
      this.delivered.set(key, BigInt(entry.offset));
      this.offsets.set(key, BigInt(entry.offset));
    }
  }

  async disconnect(): Promise<void> {
    this.closed = true;
    this.broker.leave(this.groupId, this);
  }

  onAssign(listener: (assignment: GroupAssignment) => void): void {
    this.assignListener = listener;
  }

  onRevoke(listener: () => void): void {
    this.revokeListener = listener;
  }

  onCrash(listener: (error: Error) => void): void {
    this.crashListener = listener;
  }

  /**
   * @internal - the broker reassigned this consumer.
   * @param assignment its new partitions
   */
  assign(assignment: GroupAssignment): void {
    const previous = JSON.stringify(this.assignment);
    if (previous === JSON.stringify(assignment)) {
      return;
    }
    this.revokeListener?.();
    this.assignment = assignment;
    this.assignListener?.(assignment);
  }

  /**
   * @internal - a topic this consumer watches gained a record.
   */
  wake(): void {
    void this.drain();
  }

  /**
   * Commit up to and including the last message of a batch.
   * @param key the `topic/partition` key
   * @param messages the batch
   */
  private async commitKey(key: string, messages: Array<KafkaMessage>): Promise<void> {
    const last = messages[messages.length - 1];
    const [topic, partition] = key.split("/");
    await this.commitOffsets([{topic, partition: Number(partition), offset: (BigInt(last.offset) + BigInt(1)).toString()}]);
  }

  /**
   * Where this consumer starts on a partition it has no committed offset for.
   *
   * `fromBeginning` reads the whole log; the default starts at the current end, which is what a
   * consumer group does when it has no committed offset — replaying history is opt-in.
   *
   * @param topic the topic
   * @param partition the partition
   */
  private initialOffset(topic: string, partition: number): bigint {
    if (this.options.fromBeginning === true) {
      return BigInt("0");
    }
    const log = this.broker.read(topic, partition, BigInt("0"));
    return log.length === 0 ? BigInt("0") : log[log.length - 1].offset + BigInt(1);
  }

  /**
   * Read every assigned partition from its committed offset and hand it to the handler.
   *
   * Drains are serialised. The broker wakes a consumer per append, so a second append can arrive
   * while the first batch is still being handled; without the lock both drains read from the same
   * offset and the same record is delivered twice, which would hide an at-least-once bug behind a
   * fake one.
   */
  private async drain(): Promise<void> {
    if (this.draining) {
      this.pendingDrain = true;
      return;
    }
    this.draining = true;
    try {
      let again = true;
      while (again && !this.closed) {
        this.pendingDrain = false;
        const before = this.cursorSnapshot();
        const healthy = await this.drainOnce();
        /**
         * Keep reading while the cursor moved and there is more in the log, which is what a real
         * client does. A batch that resolved nothing stops the loop instead of spinning on it: the
         * same records are re-fetched on the next wake, which is the failure mode being modelled.
         */
        const advanced = this.cursorAdvanced(before);
        again = healthy && (advanced || this.pendingDrain) && this.hasMore();
      }
    } finally {
      this.draining = false;
    }
  }

  /** the fetch cursor of every assigned partition, for a before/after comparison */
  private cursorSnapshot(): Map<string, bigint> {
    return new Map(this.delivered);
  }

  /**
   * Whether any cursor moved.
   * @param before the snapshot taken before the pass
   */
  private cursorAdvanced(before: Map<string, bigint>): boolean {
    for (const [key, value] of this.delivered) {
      if (before.get(key) !== value) {
        return true;
      }
    }
    return false;
  }

  /** whether any assigned, unpaused partition has records past its cursor */
  private hasMore(): boolean {
    for (const [topic, partitions] of Object.entries(this.assignment)) {
      for (const partition of partitions) {
        const key = `${topic}/${partition}`;
        if (this.paused.has(key)) {
          continue;
        }
        const from = this.delivered.get(key);
        if (from === undefined || this.broker.read(topic, partition, from).length > 0) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * One pass over the assignment.
   * @returns whether the consumer is still healthy
   */
  private async drainOnce(): Promise<boolean> {
    if (!this.running || this.closed || this.runOptions === undefined) {
      return false;
    }
    for (const [topic, partitions] of Object.entries(this.assignment)) {
      for (const partition of partitions) {
        if (this.paused.has(`${topic}/${partition}`)) {
          continue;
        }
        const key = `${topic}/${partition}`;
        /** seeded once from the commit, exactly as kafkajs seeds `resolvedOffsets` */
        if (!this.delivered.has(key)) {
          this.delivered.set(key, this.offsets.get(key) ?? this.initialOffset(topic, partition));
        }
        const from = this.delivered.get(key) as bigint;
        const available = this.broker.read(topic, partition, from);
        if (available.length === 0) {
          continue;
        }
        const messages: Array<KafkaMessage> = available.map(item => ({
          topic,
          partition,
          offset: item.offset.toString(),
          key: item.key,
          value: item.value,
          headers: item.headers,
          timestamp: item.timestamp
        }));
        try {
          await this.runOptions({
            topic,
            partition,
            messages,
            highWatermark: available[available.length - 1].offset.toString(),
            commitOffsetsIfNecessary: async () => this.commitKey(key, messages),
            resolveOffset: (offset: string) => {
              this.delivered.set(key, BigInt(offset) + BigInt(1));
            }
          });
          /**
           * How far the read cursor moves is the client's contract, not the handler's convenience.
           *
           * With `eachBatchAutoResolve` the client resolves the last offset itself; without it the
           * cursor only advances to what the handler resolved — and if the handler resolved nothing,
           * it does not advance at all, so the same batch is fetched again. Modelling that is what
           * lets the suite catch a group that forgets to resolve.
           */
          if (this.autoResolve) {
            this.delivered.set(key, BigInt(messages[messages.length - 1].offset) + BigInt(1));
          }
        } catch (error) {
          this.crashListener?.(error as Error);
          return false;
        }
      }
    }
    return true;
  }
}

/**
 * A producer over the in-memory broker.
 */
class MemoryProducer implements KafkaProducerSeam {
  constructor(private readonly broker: MemoryBroker) {
  }

  async send(
    topic: string,
    value: Buffer | null,
    options: {key?: Buffer; headers?: Record<string, string>; partition?: number} = {}
  ): Promise<void> {
    this.broker.append(topic, value, options);
  }

  async disconnect(): Promise<void> {
    return undefined;
  }
}

/**
 * The in-memory transport.
 */
class MemoryTransport implements KafkaTransport {
  constructor(private readonly broker: MemoryBroker) {
  }

  async producer(): Promise<KafkaProducerSeam> {
    return new MemoryProducer(this.broker);
  }

  async consumer(config: {groupId: string; fromBeginning?: boolean}): Promise<KafkaConsumerSeam> {
    if (config.groupId === undefined || config.groupId === "") {
      throw new KafkaError("a consumer needs a groupId", false);
    }
    return new MemoryConsumer(this.broker, config.groupId, config);
  }

  async topics(): Promise<Array<string>> {
    return this.broker.topicNames;
  }

  async disconnect(): Promise<void> {
    return undefined;
  }
}
