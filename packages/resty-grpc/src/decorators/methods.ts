import {createMethodDecorator} from "@typeix/resty";
import {GrpcRpcShape} from "../interfaces";

/**
 * Metadata key prefix a handler decorator publishes under.
 *
 * Each decorator also serves as the metadata identity, so discovery compares the decorator function
 * rather than a string — the same approach `@Destination` and `@Subscribe` take.
 */
export const GRPC_METHOD = "@typeix:grpc:method";

/** Metadata record of one rpc handler. */
export interface GrpcMethodMetadata {
  /** the shape the decorator declares */
  shape: GrpcRpcShape;
  /** explicit rpc name, when the handler name does not match the proto */
  rpcName?: string;
}

/**
 * @since 9.5.0
 * @decorator
 * @function
 * @name Unary
 *
 * @description
 * One request, one response.
 *
 * The handler receives `@GrpcMessage()` and returns a value or a `Promise` of it.
 *
 * @param rpcName the rpc name, when it differs from the handler name
 *
 * @example
 * \@Unary()
 * sayHello(\@GrpcMessage() request: HelloRequest): HelloReply { … }
 */
export function Unary(rpcName?: string): MethodDecorator {
  return createMethodDecorator(Unary, {shape: "unary", rpcName} as GrpcMethodMetadata);
}

/**
 * @since 9.5.0
 * @decorator
 * @function
 * @name ServerStream
 *
 * @description
 * One request, many responses.
 *
 * Return an `AsyncIterable` and the binder writes each item, then ends the stream. Return a plain
 * value for a single-item stream. A throw mid-iteration keeps the items already sent and then sets
 * the status, which is what a gRPC client expects from a stream.
 *
 * @param rpcName the rpc name, when it differs from the handler name
 */
export function ServerStream(rpcName?: string): MethodDecorator {
  return createMethodDecorator(ServerStream, {shape: "server-stream", rpcName} as GrpcMethodMetadata);
}

/**
 * @since 9.5.0
 * @decorator
 * @function
 * @name ClientStream
 *
 * @description
 * Many requests, one response.
 *
 * The handler receives `@GrpcMessages()` — an `AsyncIterable` — so a large upload is never held in
 * memory, and returns one reply.
 *
 * @param rpcName the rpc name, when it differs from the handler name
 */
export function ClientStream(rpcName?: string): MethodDecorator {
  return createMethodDecorator(ClientStream, {shape: "client-stream", rpcName} as GrpcMethodMetadata);
}

/**
 * @since 9.5.0
 * @decorator
 * @function
 * @name BidiStream
 *
 * @description
 * Many requests and many responses, interleaved.
 *
 * The handler receives `@GrpcCall()` — the duplex call — and owns it, which is the only way to use
 * trailers, cancellation or manual flow control.
 *
 * @param rpcName the rpc name, when it differs from the handler name
 */
export function BidiStream(rpcName?: string): MethodDecorator {
  return createMethodDecorator(BidiStream, {shape: "bidi", rpcName} as GrpcMethodMetadata);
}
