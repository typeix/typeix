import {StompFrame, StompProtocolError, parseFrame} from "./codec";
import {StompVersion} from "./commands";

/**
 * @since 9.2.0
 * @type
 * @name FrameChunk
 *
 * @description
 * Something the stream produced: a complete frame, or a heart-beat.
 */
export type FrameChunk =
  | {kind: "frame"; frame: StompFrame}
  | {kind: "heartbeat"};

/**
 * @since 9.2.0
 * @interface
 * @name FrameBufferOptions
 *
 * @description
 * Limits applied while reassembling frames.
 */
export interface FrameBufferOptions {
  /**
   * Largest frame accepted, in bytes.
   *
   * A WebSocket message can be split arbitrarily, so a client can make the server buffer an
   * unbounded amount by sending a frame that never terminates. This bounds it.
   */
  maxFrameSize?: number;
  /** protocol version, which decides whether headers are unescaped; defaults to 1.2 */
  version?: StompVersion;
}

/**
 * Default frame ceiling: 1 MiB.
 *
 * Large enough for a realistic message, small enough that a client cannot exhaust server memory by
 * streaming a frame that never terminates. Configurable per controller.
 */
const DEFAULT_MAX_FRAME_SIZE = 1024 * 1024;

/**
 * Read the declared `content-length` out of a raw header block.
 *
 * The streaming layer needs the body length before the frame is complete, and it cannot use
 * `parseFrame` for that because the frame is, by definition, not complete yet.
 *
 * @param headerBlock raw bytes of the header block
 */
function declaredLength(headerBlock: Buffer): number | undefined {
  const lines = headerBlock.toString("utf8").split("\n");
  for (const line of lines.slice(1)) {
    const text = line.replace(/\r$/, "");
    if (text.startsWith("content-length:")) {
      const value = text.slice("content-length:".length);
      return /^\d+$/.test(value) ? Number(value) : undefined;
    }
  }
  return undefined;
}

/**
 * @since 9.2.0
 * @class
 * @name FrameBuffer
 * @constructor
 *
 * @description
 * Turn a byte stream into frames.
 *
 * A WebSocket message is not a frame: a client may send half a frame, several frames in one
 * message, or a heart-beat before a frame. This buffer is the only place that knows where a frame
 * ends, and it is deliberately separate from the codec so both can be tested without a socket.
 *
 * @example
 * const buffer = new FrameBuffer();
 * for (const chunk of buffer.push(received)) {
 *   if (chunk.kind === "frame") { ... }
 * }
 */
export class FrameBuffer {
  private pending: Buffer = Buffer.alloc(0);
  private readonly maxFrameSize: number;
  private readonly version: StompVersion;

  /**
   * @param options limits and protocol version
   */
  constructor(options?: FrameBufferOptions) {
    this.maxFrameSize = options?.maxFrameSize ?? DEFAULT_MAX_FRAME_SIZE;
    this.version = options?.version ?? "1.2";
  }

  /** bytes currently waiting for the rest of a frame, for diagnostics and tests */
  get size(): number {
    return this.pending.length;
  }

  /**
   * Append a chunk and read everything that is now complete.
   *
   * @param chunk bytes as they arrived
   * @returns complete frames and heart-beats, in order
   * @throws StompProtocolError when a frame is malformed or exceeds `maxFrameSize`
   */
  push(chunk: Buffer): Array<FrameChunk> {
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    const chunks: Array<FrameChunk> = [];
    for (;;) {
      const skipped = this.skipHeartbeats(chunks);
      if (skipped) {
        continue;
      }
      if (this.pending.length === 0) {
        return chunks;
      }
      const frame = this.nextFrame();
      if (frame === undefined) {
        this.assertWithinLimit();
        return chunks;
      }
      chunks.push({kind: "frame", frame});
    }
  }

  /**
   * Consume leading EOLs as heart-beats.
   *
   * Only called at a frame boundary, which is the only position where an EOL is a heart-beat rather
   * than part of a frame.
   *
   * @param chunks collects the result
   * @returns whether anything was consumed
   */
  private skipHeartbeats(chunks: Array<FrameChunk>): boolean {
    let consumed = false;
    while (this.pending.length > 0) {
      if (this.pending[0] === 0x0a) {
        this.pending = this.pending.subarray(1);
        chunks.push({kind: "heartbeat"});
        consumed = true;
        continue;
      }
      if (this.pending[0] === 0x0d && this.pending[1] === 0x0a) {
        this.pending = this.pending.subarray(2);
        chunks.push({kind: "heartbeat"});
        consumed = true;
        continue;
      }
      break;
    }
    return consumed;
  }

  /**
   * Pull one complete frame off the front, if there is one.
   * @returns the frame, or undefined when more bytes are needed
   */
  private nextFrame(): StompFrame | undefined {
    const headerEnd = this.findHeaderEnd();
    if (headerEnd < 0) {
      return undefined;
    }
    const length = declaredLength(this.pending.subarray(0, headerEnd));
    if (length !== undefined) {
      return this.frameOfLength(headerEnd, length);
    }
    return this.frameOfTerminator(headerEnd);
  }

  /**
   * Frame whose body length is declared, so the boundary is known without scanning for a NUL.
   * @param headerEnd index just past the header block
   * @param length declared body length
   */
  private frameOfLength(headerEnd: number, length: number): StompFrame | undefined {
    const end = headerEnd + length + 1;
    if (this.pending.length < end) {
      return undefined;
    }
    this.assertFrameSize(end);
    if (this.pending[end - 1] !== 0x00) {
      throw new StompProtocolError("frame body length does not match content-length");
    }
    const frame = parseFrame(this.pending.subarray(0, end), {version: this.version});
    this.pending = this.pending.subarray(end);
    return frame;
  }

  /**
   * Frame whose body ends at the first NUL after the header block.
   * @param headerEnd index just past the header block
   */
  private frameOfTerminator(headerEnd: number): StompFrame | undefined {
    const terminator = this.pending.indexOf(0x00, headerEnd);
    if (terminator < 0) {
      return undefined;
    }
    const end = terminator + 1;
    this.assertFrameSize(end);
    const frame = parseFrame(this.pending.subarray(0, end), {version: this.version});
    this.pending = this.pending.subarray(end);
    return frame;
  }

  /**
   * Reject a complete frame that is over the limit.
   *
   * A frame that arrives in one message never reaches the "waiting" guard, so the size has to be
   * checked when the frame boundary is known as well - otherwise a client bypasses the limit simply
   * by sending the whole thing at once.
   *
   * @param total frame length in bytes
   */
  private assertFrameSize(total: number): void {
    if (total > this.maxFrameSize) {
      throw new StompProtocolError(`frame exceeds ${this.maxFrameSize} bytes`);
    }
  }

  /**
   * Index just past the blank line that ends the header block.
   * @returns the index, or -1 when the block is not complete
   */
  private findHeaderEnd(): number {
    for (let index = 0; index < this.pending.length; index++) {
      if (this.pending[index] !== 0x0a) {
        continue;
      }
      if (this.pending[index + 1] === 0x0a) {
        return index + 2;
      }
      if (this.pending[index + 1] === 0x0d && this.pending[index + 2] === 0x0a) {
        return index + 3;
      }
    }
    return -1;
  }

  /**
   * Fail instead of growing without bound.
   *
   * A frame that never terminates would otherwise let a client allocate server memory indefinitely.
   */
  private assertWithinLimit(): void {
    if (this.pending.length > this.maxFrameSize) {
      throw new StompProtocolError(`frame exceeds ${this.maxFrameSize} bytes`);
    }
  }
}
