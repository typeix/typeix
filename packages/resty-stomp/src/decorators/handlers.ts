import {createMethodDecorator} from "@typeix/resty";

/**
 * @since 9.2.0
 * @decorator
 * @function
 * @name Destination
 *
 * @description
 * Handle a `SEND` frame addressed to a destination.
 *
 * The destination may use STOMP wildcards when a handler is meant to serve a family of
 * destinations: `*` matches one segment, `**` matches the remainder. Everything is compiled once at
 * boot, so a request only compares a compiled regular expression.
 *
 * A handler receives the frame through `@FrameBody`, `@FrameHeaders`, `@FrameHeader` and
 * `@FrameParam`, and the connection through an injected `StompLink`.
 *
 * @param destination destination pattern, e.g. `/app/chat.send` or `/app/rooms/<room>`
 *
 * @example
 * \@Destination("/app/chat.send")
 * send(\@FrameBody("utf8") text: string) {
 *   this.link.send("/topic/chat", text);
 * }
 */
export function Destination(destination: string): MethodDecorator {
  return createMethodDecorator(Destination, {destination});
}

/**
 * @since 9.2.0
 * @decorator
 * @function
 * @name OnSubscribe
 *
 * @description
 * Run when a `SUBSCRIBE` frame arrives, before the subscription is registered.
 *
 * A handler that throws, or that sends an `ERROR` frame through `StompLink` and then throws, prevents
 * the subscription: the client never receives messages it was not allowed to see. The pattern is
 * matched against the `destination` header, and wildcards are allowed.
 *
 * @param destination optional destination pattern; omit it to run for every subscription
 */
export function OnSubscribe(destination?: string): MethodDecorator {
  return createMethodDecorator(OnSubscribe, {destination});
}

/**
 * @since 9.2.0
 * @decorator
 * @function
 * @name OnUnsubscribe
 *
 * @description
 * Run when a subscription is removed, either by `UNSUBSCRIBE` or because the connection closed.
 *
 * @param destination optional destination pattern; omit it to run for every unsubscribe
 */
export function OnUnsubscribe(destination?: string): MethodDecorator {
  return createMethodDecorator(OnUnsubscribe, {destination});
}

/**
 * @since 9.2.0
 * @decorator
 * @function
 * @name OnConnect
 *
 * @description
 * Run when a `CONNECT` frame has been accepted and before the `CONNECTED` frame is written.
 *
 * The return value, when it is a plain object, becomes the session attributes reachable as
 * `StompLink.attributes`. That is the hook for authentication: return the identity you resolved, or
 * throw to reject the connection.
 *
 * @example
 * \@OnConnect()
 * connect(\@FrameHeaders() headers: Record<string, string>) {
 *   return {user: headers.login ?? "guest"};
 * }
 */
export function OnConnect(): MethodDecorator {
  return createMethodDecorator(OnConnect, {});
}

/**
 * @since 9.2.0
 * @decorator
 * @function
 * @name OnDisconnect
 *
 * @description
 * Run once, when the connection closes and before the injector is destroyed.
 *
 * It runs for a `DISCONNECT` frame and for a dropped socket alike, so it is the place to release
 * resources created in `@OnConnect`.
 */
export function OnDisconnect(): MethodDecorator {
  return createMethodDecorator(OnDisconnect, {});
}

/**
 * @since 9.2.0
 * @decorator
 * @function
 * @name OnStompError
 *
 * @description
 * Run when a protocol error is raised: a malformed frame, an unsupported command or a version that
 * could not be negotiated.
 *
 * The error is still answered with a STOMP `ERROR` frame and the connection is closed — this is an
 * observation hook for logging, not a way to keep a broken session alive.
 */
export function OnStompError(): MethodDecorator {
  return createMethodDecorator(OnStompError, {});
}
