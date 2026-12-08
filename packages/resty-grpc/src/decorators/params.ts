import {Inject} from "@typeix/di";

/**
 * Token holding the decoded request message.
 */
export const GRPC_MESSAGE = "@typeix:grpc:message";

/**
 * Token holding the request stream of a client-streaming or bidirectional rpc.
 */
export const GRPC_MESSAGES = "@typeix:grpc:messages";

/**
 * Token holding the incoming `Metadata`.
 */
export const GRPC_METADATA = "@typeix:grpc:metadata";

/**
 * Token prefix for one metadata value.
 */
export const GRPC_METADATA_VALUE = "@typeix:grpc:metadataValue:";

/**
 * Token holding the `ServerCall` of the current rpc.
 */
export const GRPC_CALL = "@typeix:grpc:call";

/**
 * Token holding the resolved rpc definition (`path`, stream pair, type names).
 */
export const GRPC_METHOD = "@typeix:grpc:method";

/**
 * Token holding an `AbortSignal` that fires when the call is cancelled or its deadline passes.
 */
export const GRPC_DEADLINE = "@typeix:grpc:deadline";

/**
 * @since 9.5.0
 * @decorator
 * @function
 * @name GrpcMessage
 *
 * @description
 * The decoded request message.
 *
 * Available on unary and server-streaming rpcs, where the request is a single message. On a
 * streaming request the binder passes an `AsyncIterable` instead, which is what
 * {@link GrpcMessages} injects.
 */
export function GrpcMessage(): ParameterDecorator {
  return Inject(GRPC_MESSAGE);
}

/**
 * @since 9.5.0
 * @decorator
 * @function
 * @name GrpcMessages
 *
 * @description
 * The request stream, as an `AsyncIterable`.
 *
 * `for await` over it and the transport applies backpressure: messages are decoded as they arrive,
 * so a large upload is never held in memory at once.
 *
 * @example
 * \@ClientStream()
 * async upload(\@GrpcMessages() chunks: AsyncIterable<Chunk>): Promise<UploadReply> {
 *   for await (const chunk of chunks) { … }
 * }
 */
export function GrpcMessages(): ParameterDecorator {
  return Inject(GRPC_MESSAGES);
}

/**
 * @since 9.5.0
 * @decorator
 * @function
 * @name GrpcMetadata
 *
 * @description
 * The incoming `Metadata` object, for anything the single-value decorator does not cover.
 */
export function GrpcMetadata(): ParameterDecorator {
  return Inject(GRPC_METADATA);
}

/**
 * @since 9.5.0
 * @decorator
 * @function
 * @name GrpcMetadataValue
 *
 * @description
 * One incoming metadata entry, `undefined` when the client did not send it.
 *
 * A value is decoded as UTF-8 when it is a `Buffer`, which is what a text metadata entry is on the
 * wire.
 *
 * @param name metadata key, lowercase by gRPC convention
 *
 * @example
 * \@Unary()
 * sayHello(\@GrpcMetadataValue("authorization") authorization: string | undefined) { … }
 */
export function GrpcMetadataValue(name: string): ParameterDecorator {
  return Inject(GRPC_METADATA_VALUE + name);
}

/**
 * @since 9.5.0
 * @decorator
 * @function
 * @name GrpcCall
 *
 * @description
 * The `ServerCall` of the current rpc.
 *
 * Needed for `call.cancelled`, `call.sendMetadata()` and trailers, and it is the parameter a
 * bidirectional handler takes instead of a message.
 */
export function GrpcCall(): ParameterDecorator {
  return Inject(GRPC_CALL);
}

/**
 * @since 9.5.0
 * @decorator
 * @function
 * @name GrpcMethod
 *
 * @description
 * The resolved rpc definition: its `path`, stream pair and type names.
 *
 * Useful in an interceptor or a logging helper that should not hardcode the rpc it wraps.
 */
export function GrpcMethod(): ParameterDecorator {
  return Inject(GRPC_METHOD);
}

/**
 * @since 9.5.0
 * @decorator
 * @function
 * @name GrpcDeadline
 *
 * @description
 * An `AbortSignal` that fires when the call is cancelled or its deadline passes.
 *
 * Prefer it to polling `call.cancelled` when the work can be passed down: a database query or an
 * outbound request accepts a signal, and then a client giving up actually stops the work.
 */
export function GrpcDeadline(): ParameterDecorator {
  return Inject(GRPC_DEADLINE);
}
