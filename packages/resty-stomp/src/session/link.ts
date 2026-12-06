import {StompFrame, writeFrame} from "../protocol/codec";
import {StompVersion} from "../protocol/commands";
import {MessageRouter} from "../broker/types";

/**
 * @since 9.2.0
 * @type
 * @name AckMode
 *
 * @description
 * How a subscription acknowledges delivery, as the `ack` header defines it.
 *
 * - `auto` - the server considers a message delivered as soon as it is written
 * - `client` - ownership of a message implies ownership of everything before it on the subscription
 * - `client-individual` - every message is acknowledged on its own
 */
export type AckMode = "auto" | "client" | "client-individual";

/**
 * @since 9.2.0
 * @interface
 * @name Subscription
 *
 * @description
 * One `SUBSCRIBE`, as the hub sees it.
 *
 * The hub never touches a socket: it calls `write`, which the link closes over. That keeps the hub
 * free of transport concerns and makes it testable without one.
 */
export interface Subscription {
  /** subscription id from the `id` header, unique per connection */
  id: string;
  /** connection this subscription belongs to */
  sessionId: string;
  /** destination requested by the client */
  destination: string;
  /** acknowledgement mode */
  ack: AckMode;
  /** writes a frame to the subscriber */
  write: (frame: StompFrame) => void;
}

/**
 * @since 9.2.0
 * @interface
 * @name LinkOptions
 *
 * @description
 * What a link needs to exist.
 */
export interface LinkOptions {
  /** connection id, also used as `session` header on messages */
  id: string;
  /** negotiated protocol version */
  version: StompVersion;
  /** writes a serialized frame to the socket */
  writer: (wire: Buffer) => void;
  /** server side heart-beat, `[send, receive]` in milliseconds; `0` disables the direction */
  heartbeat?: [number, number];
  /**
   * Router for `send` and `reply`, either the in-process `StompHub` or a `BrokerRelay`.
   *
   * Without it the link writes a `MESSAGE` to its own connection, which is only useful in a unit
   * test: a real destination has subscribers, so it must go through a router.
   */
  router?: MessageRouter;
}

/**
 * @since 9.2.0
 * @class
 * @name StompLink
 * @constructor
 *
 * @description
 * The connection, as a controller sees it.
 *
 * Injected into every handler of a `@StompController`, so application code does not deal with frames
 * or sockets: `send`, `reply`, `receipt`, `ack`, `nack` and `error` cover the protocol, and
 * `subscriptions` / `attributes` expose connection state.
 *
 * @example
 * \@Destination("/app/chat.send")
 * send(\@FrameBody("utf8") text: string) {
 *   this.link.send("/topic/chat", text);
 * }
 */
export class StompLink {
  /** connection id */
  readonly id: string;
  /** negotiated protocol version */
  version: StompVersion;
  /** heart-beat negotiated for this connection */
  readonly heartbeat: [number, number];
  /** session attributes, set from the `@OnConnect` return value */
  attributes: Record<string, any> = {};
  /** the authenticated identity, when `@typeix/resty-security` resolved one */
  identity: any = undefined;
  /** false once the connection is closed or an `ERROR` was sent */
  connected = false;

  private readonly writer: (wire: Buffer) => void;
  private readonly router?: MessageRouter;
  private readonly subscriptionsById: Map<string, Subscription> = new Map();
  private counter = 0;
  private closed = false;

  /**
   * @param options connection id, version, writer and the router used by `send` and `reply`
   */
  constructor(options: LinkOptions) {
    this.id = options.id;
    this.version = options.version;
    this.heartbeat = options.heartbeat ?? [0, 0];
    this.writer = options.writer;
    this.router = options.router;
  }

  /** whether frames can still be written */
  get open(): boolean {
    return !this.closed;
  }

  /** every active subscription of this connection */
  get subscriptions(): Array<Subscription> {
    return [...this.subscriptionsById.values()];
  }

  /**
   * Record the negotiated version.
   *
   * The link exists before `CONNECT` is read — the reader needs somewhere to write an `ERROR` — so
   * negotiation corrects it in place. Everything written before this call is only `CONNECTED` and
   * `ERROR`, neither of which depends on escaping.
   *
   * @param version negotiated version
   */
  setVersion(version: StompVersion): void {
    this.version = version;
  }

  /** the writer bound to this connection, for the hub */
  writerFor(subscription: Omit<Subscription, "write">): Subscription {
    return {...subscription, write: frame => this.writeFrame(frame)};
  }

  /**
   * Track a subscription.
   * @param subscription the subscription
   */
  track(subscription: Subscription): void {
    this.subscriptionsById.set(subscription.id, subscription);
  }

  /**
   * Drop a subscription and return it.
   * @param id subscription id
   */
  untrack(id: string): Subscription | undefined {
    const subscription = this.subscriptionsById.get(id);
    this.subscriptionsById.delete(id);
    return subscription;
  }

  /**
   * Publish to a destination.
   *
   * Routed through the hub or the broker relay, so a `/topic` reaches every subscriber and a `/queue`
   * is retained for the next one — writing straight to this connection would make a broadcast private.
   * Without a router the message is written to this connection, which is what a unit test wants.
   *
   * @param destination destination to publish to
   * @param body message body
   * @param headers extra headers, e.g. `content-type`
   * @returns the `message-id`
   */
  send(destination: string, body: string | Buffer | object, headers: Record<string, string> = {}): string {
    if (this.router !== undefined) {
      return this.router.publish(destination, body, headers);
    }
    const messageId = `msg-${++this.counter}`;
    this.writeFrame(this.messageFrame(destination, body, {"message-id": messageId, ...headers}));
    return messageId;
  }

  /**
   * Answer the frame that is being handled, on its `reply-to`.
   *
   * A `SEND` without `reply-to` has nowhere to answer, so nothing is written and `undefined` is
   * returned; that is deliberate, because guessing a destination is how a private reply becomes a
   * broadcast.
   *
   * @param frame the frame being handled
   * @param body message body
   * @param headers extra headers
   */
  reply(frame: StompFrame, body: string | Buffer | object, headers: Record<string, string> = {}): string | undefined {
    const destination = frame.headers["reply-to"];
    if (destination === undefined) {
      return undefined;
    }
    return this.send(destination, body, headers);
  }

  /**
   * Acknowledge the frame that is being handled, when it carried a receipt request.
   * @param frame the frame being handled
   */
  receipt(frame?: StompFrame): void {
    const id = frame?.headers.receipt;
    if (id === undefined) {
      return;
    }
    this.writeFrame({command: "RECEIPT", headers: {"receipt-id": id}, body: Buffer.alloc(0)});
  }

  /**
   * Send an `ACK` for a message id.
   * @param messageId id of the message being acknowledged
   */
  ack(messageId: string): void {
    this.writeFrame({command: "ACK", headers: {"id": messageId}, body: Buffer.alloc(0)});
  }

  /**
   * Send a `NACK` for a message id.
   * @param messageId id of the message being rejected
   */
  nack(messageId: string): void {
    this.writeFrame({command: "NACK", headers: {"id": messageId}, body: Buffer.alloc(0)});
  }

  /**
   * Send an `ERROR` frame.
   *
   * The connection is closed afterwards, because the protocol requires it: a client that receives
   * `ERROR` must not send anything else.
   *
   * @param message human readable reason
   * @param headers extra headers, e.g. `receipt-id`
   */
  error(message: string, headers: Record<string, string> = {}): void {
    this.writeFrame({
      command: "ERROR",
      headers: {message, ...headers},
      body: Buffer.from(message, "utf8")
    });
    this.closed = true;
  }

  /** stop accepting frames without sending `ERROR` */
  end(): void {
    this.closed = true;
  }

  /**
   * Build the `MESSAGE` frame for a body of any supported shape.
   * @param destination destination
   * @param body body value
   * @param headers headers
   */
  private messageFrame(destination: string, body: string | Buffer | object, headers: Record<string, string>): StompFrame {
    const encoding = typeof body === "string" ? "utf8" : undefined;
    const payload = Buffer.isBuffer(body) ?
      body :
      Buffer.from(typeof body === "string" ? body : JSON.stringify(body), encoding ?? "utf8");
    return {
      command: "MESSAGE",
      headers: {destination, ...headers},
      body: payload
    };
  }

  /**
   * Serialize and hand a frame to the socket.
   * @param frame the frame
   */
  private writeFrame(frame: StompFrame): void {
    if (this.closed) {
      return;
    }
    this.writer(writeFrame(frame, {version: this.version}));
  }
}
