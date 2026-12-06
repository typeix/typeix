import {StompFrame} from "../protocol/codec";
import {Subscription} from "../session/link";
import {StompClient} from "./client";
import {BrokerConfig, MessageRouter, PendingReceipt} from "./types";

/**
 * What the relay remembers about one client subscription forwarded upstream.
 */
interface Upstream {
  /** id used on the broker connection, `session:client` */
  id: string;
  /** subscription id the client chose */
  clientId: string;
  /** connection the client is on */
  sessionId: string;
  /** destination the client asked for */
  destination: string;
  /** acknowledgement mode the client asked for, needed again after a reconnect */
  ack: string;
  /** writes a `MESSAGE` back to the client */
  write: (frame: StompFrame) => void;
}

/**
 * A `RECEIPT` the broker still owes a client.
 */
interface UpstreamReceipt {
  /** the id the client sent, echoed back when the broker confirms */
  clientId: string;
  /** writes the `RECEIPT` to the right connection */
  write: (frame: StompFrame) => void;
}

/**
 * @since 9.2.0
 * @class
 * @name BrokerRelay
 * @constructor
 *
 * @description
 * A `MessageRouter` that forwards to an external STOMP broker.
 *
 * The point is to stop keeping state in the process: subscriptions and `SEND`s go upstream, the
 * broker delivers, and `RECEIPT` is only answered once the broker confirmed it. Two instances of the
 * application sharing one broker then behave as one — a message published on A reaches a subscriber
 * on B, which the in-process `StompHub` cannot do.
 *
 * Each client subscription is forwarded under a namespaced id, `session:client`, because the broker
 * only knows about the one connection this relay opens. Delivery is translated back by looking that
 * id up. A broker `RECEIPT` is correlated the same way, so the client sees its own `receipt-id`.
 *
 * Subscriptions are re-established after a reconnect. A `SEND` while the session is down is refused
 * rather than dropped: a failed publish the caller can retry is better than a silent loss.
 *
 * @example
 * \@RootModule({shared_providers: [], controllers: [ChatStompController]})
 * class Application {}
 *
 * await pipeServer(server, Application);
 * await pipeStomp(server, Application, {
 *   relay: {url: "stomp://localhost:61613", login: "svc", passcode: "secret"}
 * });
 */
export class BrokerRelay implements MessageRouter {
  private readonly subscriptions: Map<string, Upstream> = new Map();
  private readonly pendingReceipts: Map<string, UpstreamReceipt> = new Map();
  private readonly sessions: Map<string, Set<string>> = new Map();
  private counter = 0;
  private ready = false;

  /**
   * @param client the outbound session, already configured but not yet connected
   * @param config the same configuration, for `forwardPrefixes`
   * @param onError reports a broker error or a delivery nobody subscribed to; default is silence
   */
  constructor(
    private readonly client: StompClient,
    private readonly config: BrokerConfig,
    private readonly onError: (error: Error) => void = () => undefined
  ) {
    this.client.onFrame(incoming => this.onUpstreamFrame(incoming));
    this.client.onState(state => {
      this.ready = state === "connected";
      if (this.ready) {
        this.resubscribe();
      }
    });
  }

  /** whether the broker session is usable right now */
  get connected(): boolean {
    return this.ready;
  }

  /**
   * Open the broker session.
   *
   * @returns a promise resolved once the broker accepted `CONNECT`
   */
  async start(): Promise<void> {
    await this.client.connect();
    this.ready = true;
  }

  /**
   * Publish through the broker.
   *
   * `message-id` is deliberately **not** sent: it is a header the broker assigns, and RabbitMQ
   * rejects a `SEND` that carries one (`'message-id' is not allowed on 'SEND'`). The returned id is
   * local bookkeeping only, so the controller API stays identical to the in-process router.
   *
   * @param destination destination to publish to
   * @param body message body
   * @param headers extra headers
   * @returns a local id for correlation
   */
  publish(destination: string, body: string | Buffer | object, headers: Record<string, string> = {}): string {
    const id = `relay-${++this.counter}`;
    const payload = Buffer.isBuffer(body) ?
      body :
      Buffer.from(typeof body === "string" ? body : JSON.stringify(body), "utf8");
    this.client.send({
      command: "SEND",
      headers: {destination, ...headers},
      body: payload
    });
    return id;
  }

  /**
   * Forward a `SEND` the application does not handle itself.
   *
   * @param frame the client frame
   * @param sessionId connection it came from, kept for the receipt correlation
   * @param write writes back to that connection
   * @returns whether it was forwarded
   */
  forwardSend(frame: StompFrame, sessionId: string, write: (reply: StompFrame) => void): boolean {
    const destination = frame.headers.destination;
    if (destination === undefined || !this.ready) {
      return false;
    }
    const prefixes = this.config.forwardPrefixes;
    if (prefixes !== undefined && !prefixes.some(prefix => destination.startsWith(prefix))) {
      return false;
    }
    void sessionId;
    const headers: Record<string, string> = {...frame.headers};
    delete headers.subscription;
    /** server-assigned headers a client has no business forwarding */
    delete headers["message-id"];
    delete headers.ack;
    if (headers.receipt !== undefined) {
      /** answered when the broker confirms, so the client id has to be correlated */
      const upstream = `receipt-${++this.counter}`;
      this.pendingReceipts.set(upstream, {clientId: headers.receipt, write});
      headers.receipt = upstream;
    }
    this.client.send({command: "SEND", headers, body: frame.body});
    return true;
  }

  /**
   * Forward a subscription to the broker.
   * @param subscription the client subscription
   */
  subscribe(subscription: Subscription, receipt?: PendingReceipt): boolean {
    const id = `${subscription.sessionId}:${subscription.id}`;
    const upstream: Upstream = {
      id,
      clientId: subscription.id,
      sessionId: subscription.sessionId,
      destination: subscription.destination,
      ack: subscription.ack,
      write: subscription.write
    };
    this.subscriptions.set(id, upstream);
    const set = this.sessions.get(subscription.sessionId) ?? new Set<string>();
    set.add(id);
    this.sessions.set(subscription.sessionId, set);
    if (!this.ready) {
      return false;
    }
    if (receipt === undefined) {
      this.client.send(this.subscribeFrame(upstream));
      return false;
    }
    /**
     * Forwarded as a receipt, so the client learns the subscription exists only once the broker
     * bound it. Answering locally would let a publisher race ahead of the binding — a topic then
     * silently loses the message, which is exactly what a real broker run showed.
     */
    const upstreamReceipt = `receipt-${++this.counter}`;
    this.pendingReceipts.set(upstreamReceipt, {clientId: receipt.id, write: receipt.reply});
    this.client.send({
      ...this.subscribeFrame(upstream),
      headers: {...this.subscribeFrame(upstream).headers, receipt: upstreamReceipt}
    });
    return true;
  }

  /**
   * Remove a subscription, locally and upstream.
   * @param subscription the client subscription
   */
  unsubscribe(subscription: Subscription, receipt?: PendingReceipt): boolean {
    const id = `${subscription.sessionId}:${subscription.id}`;
    const entry = this.subscriptions.get(id);
    if (entry === undefined) {
      return false;
    }
    this.subscriptions.delete(id);
    this.sessions.get(entry.sessionId)?.delete(id);
    if (!this.ready) {
      return false;
    }
    const headers: Record<string, string> = {id};
    if (receipt !== undefined) {
      const upstreamReceipt = `receipt-${++this.counter}`;
      this.pendingReceipts.set(upstreamReceipt, {clientId: receipt.id, write: receipt.reply});
      headers.receipt = upstreamReceipt;
      this.client.send({command: "UNSUBSCRIBE", headers, body: Buffer.alloc(0)});
      return true;
    }
    this.client.send({command: "UNSUBSCRIBE", headers, body: Buffer.alloc(0)});
    return false;
  }

  /**
   * Acknowledge a message at the broker.
   *
   * The client sends back the `message-id` it was given, and the relay forwards that value untouched,
   * so a plain pass-through is correct — the broker is the one that issued it.
   *
   * @param subscriptionId subscription the message arrived on
   * @param messageId the id the client was given
   */
  ack(subscriptionId: string, messageId: string): boolean {
    return this.passAck("ACK", subscriptionId, messageId);
  }

  /**
   * Reject a message at the broker, which is where redelivery happens.
   * @param subscriptionId subscription the message arrived on
   * @param messageId the id the client was given
   */
  nack(subscriptionId: string, messageId: string): boolean {
    return this.passAck("NACK", subscriptionId, messageId);
  }

  /**
   * Remove every subscription of a connection.
   * @param sessionId connection id
   */
  closeSession(sessionId: string): void {
    const ids = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    if (ids === undefined) {
      return;
    }
    for (const id of [...ids]) {
      this.subscriptions.delete(id);
      if (this.ready) {
        this.client.send({command: "UNSUBSCRIBE", headers: {id}, body: Buffer.alloc(0)});
      }
    }
  }

  /** close the broker session */
  close(): void {
    this.client.close();
    this.ready = false;
  }

  /**
   * Send `ACK` or `NACK` upstream, translating the subscription id.
   * @param command frame command
   * @param subscriptionId client subscription id
   * @param messageId message id
   */
  private passAck(command: "ACK" | "NACK", subscriptionId: string, messageId: string): boolean {
    if (!this.ready) {
      return false;
    }
    const upstream = [...this.subscriptions.values()].find(item => item.clientId === subscriptionId);
    const headers: Record<string, string> = {id: messageId};
    if (upstream !== undefined) {
      headers.subscription = upstream.id;
    }
    this.client.send({command, headers, body: Buffer.alloc(0)});
    return true;
  }

  /**
   * Build the upstream `SUBSCRIBE`.
   * @param upstream relay entry
   */
  private subscribeFrame(upstream: Upstream): StompFrame {
    return {
      command: "SUBSCRIBE",
      headers: {id: upstream.id, destination: upstream.destination, ack: upstream.ack},
      body: Buffer.alloc(0)
    };
  }

  /**
   * Re-establish every subscription after a reconnect, with the mode the client originally asked for.
   */
  private resubscribe(): void {
    for (const entry of this.subscriptions.values()) {
      this.client.send(this.subscribeFrame(entry));
    }
  }

  /**
   * Handle a frame the broker sent.
   * @param frame the frame
   */
  private onUpstreamFrame(frame: StompFrame): void {
    if (frame.command === "MESSAGE") {
      const upstream = this.subscriptions.get(frame.headers.subscription ?? "");
      if (upstream === undefined) {
        this.onError(new Error(`broker delivered "${frame.headers.subscription}" but no subscription matches`));
        return;
      }
      /**
       * Rebuilt rather than spread: a parsed frame still carries `rawHeaders`, and `writeFrame`
       * prefers that list, so spreading would put the upstream subscription id back on the wire.
       */
      upstream.write({
        command: frame.command,
        headers: {...frame.headers, subscription: upstream.clientId},
        body: frame.body
      });
      return;
    }
    if (frame.command === "RECEIPT") {
      const upstreamId = frame.headers["receipt-id"] ?? "";
      const pending = this.pendingReceipts.get(upstreamId);
      this.pendingReceipts.delete(upstreamId);
      if (pending !== undefined) {
        pending.write({command: "RECEIPT", headers: {"receipt-id": pending.clientId}, body: Buffer.alloc(0)});
      }
      return;
    }
    if (frame.command === "ERROR") {
      this.onError(new Error(`broker error: ${frame.headers.message ?? "unknown"}`));
    }
  }
}
