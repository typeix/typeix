import {StompFrame} from "../protocol/codec";
import {Subscription} from "../session/link";

/**
 * @since 9.2.0
 * @interface
 * @name PendingReceipt
 *
 * @description
 * A `receipt` a client asked for, handed to the router so it can answer it when the effect is real.
 *
 * The in-process hub answers immediately; a broker relay answers when the broker confirmed the
 * subscription, which is the only way a client can know a `SUBSCRIBE` has actually been bound.
 */
export interface PendingReceipt {
  /** the id the client sent */
  id: string;
  /** writes a frame back to that client */
  reply: (frame: StompFrame) => void;
}

/**
 * @since 9.2.0
 * @interface
 * @name MessageRouter
 *
 * @description
 * Where published messages and client subscriptions go.
 *
 * Two implementations exist: `StompHub` keeps everything in process, `BrokerRelay` forwards to an
 * external broker. The controller dispatch does not care which one it has, which is what makes a
 * broker a configuration change rather than a rewrite.
 */
export interface MessageRouter {
  /**
   * Publish a message.
   * @param destination destination name
   * @param body message body
   * @param headers extra headers
   * @returns the message id
   */
  publish(destination: string, body: string | Buffer | object, headers?: Record<string, string>): string;

  /**
   * Register a subscription.
   * @param subscription the subscription
   * @param receipt receipt the client asked for, when it asked for one
   * @returns whether the router will answer that receipt itself
   */
  subscribe(subscription: Subscription, receipt?: PendingReceipt): boolean;

  /**
   * Remove a subscription.
   * @param subscription the subscription
   * @param receipt receipt the client asked for, when it asked for one
   * @returns whether the router will answer that receipt itself
   */
  unsubscribe(subscription: Subscription, receipt?: PendingReceipt): boolean;

  /**
   * Acknowledge a message.
   * @param subscriptionId subscription the message was delivered to
   * @param messageId `message-id` of the message
   */
  ack(subscriptionId: string, messageId: string): boolean;

  /**
   * Reject a message.
   * @param subscriptionId subscription the message was delivered to
   * @param messageId `message-id` of the message
   */
  nack(subscriptionId: string, messageId: string): boolean;

  /**
   * Drop every subscription of a connection.
   * @param sessionId connection id
   */
  closeSession(sessionId: string): void;

  /**
   * Forward a `SEND` this server does not handle itself.
   *
   * Only a router that can reach something else implements it: the hub answers `false`, so a `SEND`
   * to an unknown destination stays an `ERROR` when there is no broker.
   *
   * @param source the frame to forward
   * @param sessionId connection it came from
   * @param write writes a frame back to that connection, for `RECEIPT`
   * @returns whether the frame was forwarded
   */
  forwardSend?(source: StompFrame, sessionId: string, write: (frame: StompFrame) => void): boolean;
}

/**
 * @since 9.2.0
 * @interface
 * @name BrokerConfig
 *
 * @description
 * How to reach an external STOMP broker.
 *
 * Both target brokers speak the same protocol on a different port, so one config covers them:
 *
 * | Broker | Url |
 * |---|---|
 * | RabbitMQ with `rabbitmq_stomp` | `stomp://localhost:61613` |
 * | ActiveMQ Artemis | `stomp://localhost:61613` |
 * | a broker behind TLS | `stomps://broker:61613` |
 * | a WebSocket endpoint | `ws://broker:15674/ws` |
 *
 * What the broker owns changes: queues become durable and shared between instances, and `ack`
 * follows the broker's delivery semantics instead of the in-process ones.
 */
export interface BrokerConfig {
  /** broker endpoint, `stomp://`, `stomps://`, `ws://` or `wss://` */
  url: string;
  /** login for `CONNECT` */
  login?: string;
  /** passcode for `CONNECT` */
  passcode?: string;
  /**
   * Virtual host header.
   *
   * RabbitMQ uses `/` by default and a configured vhost otherwise; Artemis ignores it.
   */
  virtualHost?: string;
  /** heartbeat to offer, `[cx, cy]` in milliseconds; `0` disables a direction */
  heartbeat?: [number, number];
  /** reconnect base delay in milliseconds, `0` disables reconnecting, defaults to 1000 */
  reconnectDelay?: number;
  /** reconnect delay ceiling in milliseconds, defaults to 30000 */
  maxReconnectDelay?: number;
  /** extra headers to send on `CONNECT` */
  connectHeaders?: Record<string, string>;
  /**
   * Prefix a `SEND` must carry to be forwarded, when this server should not serve it.
   *
   * Defaults to forwarding everything that matches no local `@Destination` handler.
   */
  forwardPrefixes?: Array<string>;
}
