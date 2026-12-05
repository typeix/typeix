import {Inject} from "@typeix/resty";

/**
 * Token prefix for the frame body, the way `@PathParam("id")` uses `PATH_PARAM + "id"`.
 *
 * `@FrameBody("utf8")` and `@FrameBody()` differ only by the suffix, so one token family covers both.
 */
export const FRAME_BODY = "@typeix:stomp:frameBody:";

/** Token holding every frame header as a record. */
/** Token holding the frame itself, for `link.reply()` and `link.receipt()`. */
export const FRAME = "@typeix:stomp:frame";

export const FRAME_HEADERS = "@typeix:stomp:frameHeaders";

/** Token prefix for one frame header. */
export const FRAME_HEADER = "@typeix:stomp:frameHeader:";

/** Token prefix for a value captured from the destination pattern. */
export const FRAME_PARAM = "@typeix:stomp:frameParam:";

/**
 * @since 9.2.0
 * @decorator
 * @function
 * @name FrameBody
 *
 * @description
 * The frame body.
 *
 * Without an argument the handler receives the raw `Buffer`, which is the only lossless choice for a
 * binary body. With `"utf8"` it receives a string, decoded with that encoding.
 *
 * @param encoding optional encoding; omit it to receive a `Buffer`
 *
 * @example
 * \@Destination("/app/chat.send")
 * send(\@FrameBody("utf8") text: string) {}
 */
export function FrameBody(encoding?: BufferEncoding): ParameterDecorator {
  return Inject(FRAME_BODY + (encoding ?? ""));
}

/**
 * @since 9.2.0
 * @decorator
 * @function
 * @name FrameHeaders
 *
 * @description
 * Every header of the frame as a `Record<string, string>`, first value winning for a repeated header
 * as the protocol requires.
 */
export function FrameHeaders(): ParameterDecorator {
  return Inject(FRAME_HEADERS);
}

/**
 * @since 9.2.0
 * @decorator
 * @function
 * @name FrameHeader
 *
 * @description
 * One header of the frame, `undefined` when it is absent.
 *
 * @param name header name, case sensitive as STOMP defines it
 *
 * @example
 * \@Destination("/app/chat.send")
 * send(\@FrameHeader("receipt") receipt: string) {}
 */
export function FrameHeader(name: string): ParameterDecorator {
  return Inject(FRAME_HEADER + name);
}

/**
 * @since 9.2.0
 * @decorator
 * @function
 * @name FrameParam
 *
 * @description
 * A value captured from the destination pattern.
 *
 * `@Destination("/app/rooms/<room>/messages")` with `@FrameParam("room")` yields the segment between
 * the slashes. This is the STOMP counterpart of `@PathParam`.
 *
 * @param name capture name
 *
 * @example
 * \@Destination("/app/rooms/<room>/messages")
 * send(\@FrameParam("room") room: string) {}
 */
export function FrameParam(name: string): ParameterDecorator {
  return Inject(FRAME_PARAM + name);
}

/**
 * @since 9.2.0
 * @decorator
 * @function
 * @name Frame
 *
 * @description
 * The frame being handled.
 *
 * Pass it to `StompLink.reply()` to answer on the frame's `reply-to`, or to `StompLink.receipt()` to
 * acknowledge the work; both need the frame to know where to answer and which `receipt` to satisfy.
 *
 * @example
 * \@Destination("/app/echo")
 * echo(\@Frame() frame: StompFrame, \@FrameBody("utf8") text: string) {
 *   this.link.reply(frame, text);
 * }
 */
export function Frame(): ParameterDecorator {
  return Inject(FRAME);
}
