import {isUtf8} from "buffer";
import {CRLF, NUL, StompCommand, StompVersion, isCommand} from "./commands";

/**
 * @since 9.2.0
 * @interface
 * @name StompFrame
 *
 * @description
 * One parsed frame.
 *
 * The body stays a `Buffer` on purpose: STOMP 1.2 allows a binary body when `content-length` is
 * present, and converting to a string at the protocol layer would make that impossible to do
 * correctly further up.
 */
export interface StompFrame {
  /** frame command, e.g. `SEND` */
  command: StompCommand;
  /**
   * headers by name, first value wins
   *
   * STOMP 1.1+ says a repeated header keeps only the first value, which is why this is a record and
   * the full list is kept separately.
   */
  headers: Record<string, string>;
  /** every header in wire order, duplicates included; omitted on a hand-built frame */
  rawHeaders?: Array<[string, string]>;
  /** frame body, empty for frames without one */
  body: Buffer;
}

/**
 * @since 9.2.0
 * @class
 * @name StompProtocolError
 * @constructor
 *
 * @description
 * A frame that cannot be understood.
 *
 * The session turns this into an `ERROR` frame and closes the connection; it never reaches a
 * controller.
 */
export class StompProtocolError extends Error {
  /**
   * @param message what was wrong with the frame
   * @param command the frame command, when it could be read
   */
  constructor(message: string, readonly command?: string) {
    super(message);
    this.name = "StompProtocolError";
  }
}

/**
 * @since 9.2.0
 * Escape a header name or value, per the STOMP 1.1/1.2 rules.
 *
 * Done character by character: a chained `replace` would turn an escaped backslash into a new
 * escape sequence on the second pass.
 * @param value raw header text
 */
export function escapeHeader(value: string): string {
  let result = "";
  for (const char of value) {
    switch (char) {
      case "\\":
        result += "\\\\";
        break;
      case "\r":
        result += "\\r";
        break;
      case "\n":
        result += "\\n";
        break;
      case ":":
        result += "\\c";
        break;
      default:
        result += char;
    }
  }
  return result;
}

/**
 * @since 9.2.0
 * Reverse of {@link escapeHeader}.
 * @param value escaped header text
 * @throws StompProtocolError on an unknown escape sequence
 */
export function unescapeHeader(value: string): string {
  if (!value.includes("\\")) {
    return value;
  }
  let result = "";
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char !== "\\") {
      result += char;
      continue;
    }
    const next = value[++index];
    if (next === undefined) {
      throw new StompProtocolError("header ends with an escape character");
    }
    switch (next) {
      case "\\":
        result += "\\";
        break;
      case "r":
        result += "\r";
        break;
      case "n":
        result += "\n";
        break;
      case "c":
        result += ":";
        break;
      default:
        throw new StompProtocolError(`invalid header escape sequence "\\${next}"`);
    }
  }
  return result;
}

/**
 * @since 9.2.0
 * @interface
 * @name WriteFrameOptions
 *
 * @description
 * How a frame is serialized.
 */
export interface WriteFrameOptions {
  /** protocol version, which decides whether headers are escaped; defaults to 1.2 */
  version?: StompVersion;
  /**
   * When to emit `content-length`.
   *
   * `"auto"` (the default) emits it only when the body needs it, i.e. when it contains a NUL or is
   * not valid UTF-8. `true` always emits it, `false` never does.
   */
  contentLength?: boolean | "auto";
}

const DEFAULT_WRITE: Required<WriteFrameOptions> = {version: "1.2", contentLength: "auto"};

function needsContentLength(body: Buffer): boolean {
  return body.includes(0) || !isUtf8(body);
}

/**
 * @since 9.2.0
 * @function
 * @name writeFrame
 *
 * @description
 * Serialize a frame, including the trailing NUL.
 *
 * `content-length` is written when the body requires it, because a NUL inside a body is otherwise
 * indistinguishable from the frame terminator.
 *
 * @param frame the frame
 * @param options serialization options
 * @returns the wire representation
 */
export function writeFrame(frame: StompFrame, options?: WriteFrameOptions): Buffer {
  const config = {...DEFAULT_WRITE, ...(options ?? {})};
  const escape = config.version !== "1.0";
  const lines: Array<string> = [frame.command];
  const headers: Array<[string, string]> = frame.rawHeaders ?? Object.entries(frame.headers);
  const sendLength = config.contentLength === true ||
    (config.contentLength === "auto" && needsContentLength(frame.body));
  for (const [name, value] of headers) {
    if (sendLength && name === "content-length") {
      continue;
    }
    lines.push(`${escape ? escapeHeader(name) : name}:${escape ? escapeHeader(value) : value}`);
  }
  if (sendLength) {
    lines.push(`content-length:${frame.body.length}`);
  }
  const head = Buffer.from(`${lines.join(CRLF)}${CRLF}${CRLF}`, "utf8");
  return Buffer.concat([head, frame.body, Buffer.from(NUL, "utf8")]);
}

/**
 * Find the end of the header block.
 *
 * Both `\n\n` and `\n\r\n` end it, because a client may use LF or CRLF and this package accepts
 * either on input while always writing CRLF.
 *
 * @param input buffer being scanned
 * @param from index to start at
 * @returns the index just past the blank line, or -1 when the block is not complete yet
 */
function findHeaderEnd(input: Buffer, from: number): number {
  for (let index = from; index < input.length; index++) {
    if (input[index] !== 0x0a) {
      continue;
    }
    if (input[index + 1] === 0x0a) {
      return index + 2;
    }
    if (input[index + 1] === 0x0d && input[index + 2] === 0x0a) {
      return index + 3;
    }
  }
  return -1;
}

/**
 * Split the header block into a command and headers.
 * @param block raw header text, without the terminating blank line
 * @param escape whether to unescape names and values
 */
function parseHead(block: string, escape: boolean): {command: string; raw: Array<[string, string]>} {
  const [first, ...headerLines] = block.split("\n");
  const command = first.replace(/\r$/, "").trim();
  if (command === "" || !isCommand(command)) {
    throw new StompProtocolError(`unknown frame command "${command}"`, command === "" ? undefined : command);
  }
  const raw: Array<[string, string]> = [];
  for (const line of headerLines) {
    const text = line.replace(/\r$/, "");
    if (text === "") {
      continue;
    }
    const separator = text.indexOf(":");
    if (separator <= 0) {
      throw new StompProtocolError(`malformed header line "${text}"`, command);
    }
    const name = text.slice(0, separator);
    const value = text.slice(separator + 1);
    raw.push([escape ? unescapeHeader(name) : name, escape ? unescapeHeader(value) : value]);
  }
  return {command, raw};
}

/**
 * @since 9.2.0
 * @function
 * @name parseFrame
 *
 * @description
 * Parse exactly one complete frame, including its trailing NUL.
 *
 * The caller is responsible for framing; see `FrameBuffer` for turning a stream into complete
 * frames. `content-length`, when present, is authoritative, which is the only way a body may
 * contain a NUL.
 *
 * @param input one frame, NUL included
 * @param options protocol version, which decides whether headers are unescaped; defaults to 1.2
 * @throws StompProtocolError when the frame is truncated, malformed or over-long
 */
export function parseFrame(input: Buffer, options?: {version?: StompVersion}): StompFrame {
  const version = options?.version ?? "1.2";
  const escape = version !== "1.0";
  const headerEnd = findHeaderEnd(input, 0);
  if (headerEnd < 0) {
    throw new StompProtocolError("frame header block is not terminated");
  }
  const {command, raw} = parseHead(input.subarray(0, headerEnd).toString("utf8"), escape);
  const headers: Record<string, string> = {};
  for (const [name, value] of raw) {
    if (!Object.prototype.hasOwnProperty.call(headers, name)) {
      headers[name] = value;
    }
  }
  const declared = headers["content-length"];
  let body: Buffer;
  if (declared !== undefined) {
    if (!/^\d+$/.test(declared)) {
      throw new StompProtocolError(`invalid content-length "${declared}"`, command);
    }
    const length = Number(declared);
    const end = headerEnd + length;
    if (end >= input.length) {
      throw new StompProtocolError("frame body is shorter than content-length", command);
    }
    if (input[end] !== 0x00) {
      throw new StompProtocolError("frame body length does not match content-length", command);
    }
    body = input.subarray(headerEnd, end);
  } else {
    const terminator = input.indexOf(0x00, headerEnd);
    if (terminator < 0) {
      throw new StompProtocolError("frame is not terminated by NUL", command);
    }
    body = input.subarray(headerEnd, terminator);
  }
  return {command: command as StompCommand, headers, rawHeaders: raw, body};
}
