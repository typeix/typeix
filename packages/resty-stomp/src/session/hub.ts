import {StompFrame} from "../protocol/codec";
import {CompiledDestination, compileDestination, matchDestination} from "./registry";
import {Subscription} from "./link";
import {MessageRouter, PendingReceipt} from "../broker/types";

/**
 * @since 9.2.0
 * @interface
 * @name StompHubOptions
 *
 * @description
 * Bounds and queue behaviour.
 *
 * Every limit exists because this hub keeps state in process memory: without them a client could
 * grow a queue until the process dies.
 */
export interface StompHubOptions {
  /** destination prefix routed as a queue; everything else is a topic, defaults to `/queue` */
  queuePrefix?: string;
  /** destination prefix routed as a topic, defaults to `/topic` */
  topicPrefix?: string;
  /** messages a queue may hold before the overflow policy applies, defaults to 10 000 */
  maxQueueDepth?: number;
  /** unacknowledged messages one subscription may hold, defaults to 1 000 */
  maxInFlight?: number;
  /** what to do when a queue is full, defaults to `reject` */
  queueOverflow?: "reject" | "drop-oldest";
}

/**
 * @since 9.2.0
 * @interface
 * @name QueuedMessage
 *
 * @description
 * One message a queue holds.
 */
export interface QueuedMessage {
  /** generated id, also the `message-id` header and what an `ACK` refers to */
  id: string;
  /** destination it was sent to, so it can be routed on redelivery */
  destination: string;
  /** serialized frame handed to the subscriber */
  frame: StompFrame;
  /** whether it has already been delivered at least once */
  redelivered: boolean;
}

interface QueueState {
  /** destination name */
  destination: string;
  /** not yet delivered */
  pending: Array<QueuedMessage>;
  /** delivered, waiting for an acknowledgement */
  inFlight: Map<string, {message: QueuedMessage; subscriptionId: string; sessionId: string}>;
  /** subscribers in round-robin order */
  subscribers: Array<Subscription>;
  /** next subscriber to try */
  cursor: number;
}

/**
 * @since 9.2.0
 * @class
 * @name StompHub
 * @constructor
 *
 * @description
 * In-process message routing for every `@StompController` of one application.
 *
 * `/topic/...` is fan-out: a message reaches every matching subscription and is then forgotten.
 * `/queue/...` is round-robin with retention: a message stays `pending` until a subscriber is
 * available, moves to `in-flight` when it is written, and is removed only when acknowledged.
 *
 * The consequence worth knowing: a queue is **in process only**. Nothing survives a restart, and a
 * second application instance does not share it. A real queue needs a broker; see the README.
 *
 * @example
 * \@Destination("/app/chat.send")
 * send(\@FrameBody("utf8") text: string) {
 *   this.hub.publish("/topic/chat", text);
 * }
 */
export class StompHub implements MessageRouter {
  private readonly queues: Map<string, QueueState> = new Map();
  private readonly topics: Map<string, Array<Subscription>> = new Map();
  /**
   * Compiled topic patterns.
   *
   * Kept beside `topics` so publishing tests a `RegExp` instead of recompiling the pattern on every
   * message — the same parse-once rule the controller side follows.
   */
  private readonly compiledTopics: Map<string, CompiledDestination> = new Map();
  private readonly options: Required<StompHubOptions>;
  private counter = 0;

  /**
   * @param options prefixes and limits; every default is documented on `StompHubOptions`
   */
  constructor(options: StompHubOptions = {}) {
    this.options = {
      queuePrefix: options.queuePrefix ?? "/queue",
      topicPrefix: options.topicPrefix ?? "/topic",
      maxQueueDepth: options.maxQueueDepth ?? 10_000,
      maxInFlight: options.maxInFlight ?? 1_000,
      queueOverflow: options.queueOverflow ?? "reject"
    };
  }

  /**
   * Whether a destination is routed as a queue.
   * @param destination destination name
   */
  isQueue(destination: string): boolean {
    const prefix = this.options.queuePrefix;
    /**
     * On a path boundary, so `/queues/report` is not mistaken for a `/queue` destination just because
     * the string starts with the prefix.
     */
    return destination === prefix || destination.startsWith(`${prefix}/`);
  }

  /**
   * Register a subscription.
   *
   * A queue subscriber immediately receives whatever is already pending, which is what makes a late
   * subscriber get messages a disconnected one never acknowledged.
   *
   * @param subscription the subscription
   */
  subscribe(subscription: Subscription, receipt?: PendingReceipt): boolean {
    void receipt;
    if (this.isQueue(subscription.destination)) {
      const queue = this.queueFor(subscription.destination);
      queue.subscribers.push(subscription);
      this.pump(queue);
      return false;
    }
    const key = subscription.destination;
    const list = this.topics.get(key) ?? [];
    list.push(subscription);
    this.topics.set(key, list);
    if (!this.compiledTopics.has(key)) {
      this.compiledTopics.set(key, compileDestination(key));
    }
    return false;
  }

  /**
   * Remove a subscription, returning its in-flight messages to the queue.
   * @param subscription the subscription, or its id
   */
  unsubscribe(subscription: Subscription | {id: string; sessionId: string; destination: string}, receipt?: PendingReceipt): boolean {
    void receipt;
    const queue = this.queues.get(subscription.destination);
    if (queue !== undefined) {
      queue.subscribers = queue.subscribers.filter(item => item.id !== subscription.id);
      for (const [messageId, entry] of [...queue.inFlight.entries()]) {
        if (entry.subscriptionId === subscription.id) {
          queue.inFlight.delete(messageId);
          queue.pending.unshift({...entry.message, redelivered: true});
        }
      }
      this.pump(queue);
      return false;
    }
    const list = this.topics.get(subscription.destination);
    if (list !== undefined) {
      this.topics.set(subscription.destination, list.filter(item => item.id !== subscription.id));
    }
    return false;
  }

  /**
   * Remove every subscription of a connection.
   * @param sessionId connection id
   */
  closeSession(sessionId: string): void {
    const subscriptions: Array<Subscription> = [];
    for (const list of this.topics.values()) {
      subscriptions.push(...list.filter(item => item.sessionId === sessionId));
    }
    for (const queue of this.queues.values()) {
      subscriptions.push(...queue.subscribers.filter(item => item.sessionId === sessionId));
    }
    for (const subscription of subscriptions) {
      this.unsubscribe(subscription);
    }
  }

  /**
   * Publish a message.
   *
   * A topic fans out to every matching subscription. A queue appends and then delivers to the next
   * available subscriber, so publishing to a queue never blocks.
   *
   * @param destination destination name
   * @param body message body, encoded as UTF-8 when it is a string
   * @param headers extra headers copied onto the `MESSAGE`
   * @returns the message id, the same value a subscriber sees in `message-id`
   * @throws Error when a queue is full and the policy is `reject`
   */
  publish(destination: string, body: string | Buffer | object, headers: Record<string, string> = {}): string {
    const id = `q-${++this.counter}`;
    const payload = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body), "utf8");
    if (this.isQueue(destination)) {
      const queue = this.queueFor(destination);
      if (queue.pending.length >= this.options.maxQueueDepth) {
        if (this.options.queueOverflow === "reject") {
          throw new Error(`queue ${destination} is full (${this.options.maxQueueDepth} messages)`);
        }
        queue.pending.shift();
      }
      queue.pending.push({
        id,
        destination,
        redelivered: false,
        frame: {command: "MESSAGE", headers: {destination, "message-id": id, ...headers}, body: payload}
      });
      this.pump(queue);
      return id;
    }
    for (const subscription of this.subscribersOf(destination)) {
      subscription.write({
        command: "MESSAGE",
        headers: {
          destination,
          "message-id": id,
          subscription: subscription.id,
          ...headers
        },
        body: payload
      });
    }
    return id;
  }

  /**
   * Acknowledge a delivered queue message.
   * @param subscriptionId subscription the message was delivered to
   * @param messageId `message-id` of the `MESSAGE`
   * @returns whether a message was actually acknowledged
   */
  ack(subscriptionId: string, messageId: string): boolean {
    for (const queue of this.queues.values()) {
      const entry = queue.inFlight.get(messageId);
      if (entry !== undefined && entry.subscriptionId === subscriptionId) {
        queue.inFlight.delete(messageId);
        this.pump(queue);
        return true;
      }
    }
    return false;
  }

  /**
   * Reject a delivered queue message, which returns it to the head of the queue.
   * @param subscriptionId subscription the message was delivered to
   * @param messageId `message-id` of the `MESSAGE`
   * @returns whether a message was actually rejected
   */
  nack(subscriptionId: string, messageId: string): boolean {
    for (const queue of this.queues.values()) {
      const entry = queue.inFlight.get(messageId);
      if (entry !== undefined && entry.subscriptionId === subscriptionId) {
        queue.inFlight.delete(messageId);
        queue.pending.unshift({...entry.message, redelivered: true});
        this.pump(queue);
        return true;
      }
    }
    return false;
  }

  /** queue depth and in-flight count, for diagnostics and tests */
  stats(destination: string): {pending: number; inFlight: number; subscribers: number} {
    const queue = this.queues.get(destination);
    if (queue === undefined) {
      return {pending: 0, inFlight: 0, subscribers: this.subscribersOf(destination).length};
    }
    return {pending: queue.pending.length, inFlight: queue.inFlight.size, subscribers: queue.subscribers.length};
  }

  /**
   * Every subscription a topic message would reach.
   *
   * Topic subscriptions may use wildcards, so this compares a compiled pattern per subscription
   * rather than looking the destination up directly.
   *
   * @param destination destination name
   */
  subscribersOf(destination: string): Array<Subscription> {
    const result: Array<Subscription> = [];
    for (const [pattern, list] of this.topics.entries()) {
      const compiled = this.compiledTopics.get(pattern);
      if (compiled !== undefined && matchDestination(compiled, destination) !== null) {
        result.push(...list);
      }
    }
    return result;
  }

  /**
   * Deliver queued messages until the queue is empty or nobody can take more.
   * @param queue the queue to drain
   */
  private pump(queue: QueueState): void {
    while (queue.pending.length > 0 && queue.subscribers.length > 0) {
      const message = queue.pending[0];
      const subscription = this.pickSubscriber(queue);
      if (subscription === undefined) {
        return;
      }
      queue.pending.shift();
      const delivery: StompFrame = {
        ...message.frame,
        headers: {
          ...message.frame.headers,
          subscription: subscription.id,
          ...(message.redelivered ? {redelivered: "true"} : {})
        }
      };
      subscription.write(delivery);
      if (subscription.ack !== "auto") {
        queue.inFlight.set(message.id, {message, subscriptionId: subscription.id, sessionId: subscription.sessionId});
      }
    }
  }

  /**
   * Next subscriber in round-robin order that still has room in flight.
   * @param queue the queue
   */
  private pickSubscriber(queue: QueueState): Subscription | undefined {
    for (let attempt = 0; attempt < queue.subscribers.length; attempt++) {
      const index = (queue.cursor + attempt) % queue.subscribers.length;
      const candidate = queue.subscribers[index];
      const inFlight = [...queue.inFlight.values()].filter(item => item.subscriptionId === candidate.id).length;
      if (inFlight < this.options.maxInFlight) {
        queue.cursor = (index + 1) % queue.subscribers.length;
        return candidate;
      }
    }
    return undefined;
  }

  /**
   * Queue state, created on demand.
   * @param destination destination name
   */
  private queueFor(destination: string): QueueState {
    const existing = this.queues.get(destination);
    if (existing !== undefined) {
      return existing;
    }
    const created: QueueState = {
      destination,
      pending: [],
      inFlight: new Map(),
      subscribers: [],
      cursor: 0
    };
    this.queues.set(destination, created);
    return created;
  }
}
