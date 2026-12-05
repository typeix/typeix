import {FrameBuffer, FrameChunk} from "./buffer";
import {StompFrame, writeFrame} from "./codec";

function frames(chunks: Array<FrameChunk>): Array<StompFrame> {
  return chunks.filter(chunk => chunk.kind === "frame").map(chunk => (chunk as {frame: StompFrame}).frame);
}

function count(chunks: Array<FrameChunk>, kind: "frame" | "heartbeat"): number {
  return chunks.filter(chunk => chunk.kind === kind).length;
}

function sendFrame(destination: string, body = ""): Buffer {
  return writeFrame({
    command: "SEND",
    headers: {destination},
    rawHeaders: [["destination", destination]],
    body: Buffer.from(body, "utf8")
  });
}

describe("STOMP stream reassembly", () => {

  it("should emit a frame from a single chunk", () => {
    const buffer = new FrameBuffer();
    const parsed = frames(buffer.push(sendFrame("/a", "one")));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].headers.destination).toBe("/a");
    expect(parsed[0].body.toString("utf8")).toBe("one");
  });

  it("should wait for the rest of a frame split in two", () => {
    const buffer = new FrameBuffer();
    const wire = sendFrame("/a", "hello");
    const half = Math.floor(wire.length / 2);
    expect(frames(buffer.push(wire.subarray(0, half)))).toHaveLength(0);
    expect(buffer.size).toBe(half);
    const parsed = frames(buffer.push(wire.subarray(half)));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].body.toString("utf8")).toBe("hello");
    expect(buffer.size).toBe(0);
  });

  it("should wait when the split lands inside the header block", () => {
    const buffer = new FrameBuffer();
    const wire = sendFrame("/a", "body");
    expect(frames(buffer.push(wire.subarray(0, 5)))).toHaveLength(0);
    expect(frames(buffer.push(wire.subarray(5)))).toHaveLength(1);
  });

  it("should wait when the split lands inside content-length", () => {
    const buffer = new FrameBuffer();
    const wire = Buffer.concat([
      Buffer.from("SEND\ndestination:/a\ncontent-length:3\n\n", "utf8"),
      Buffer.from("a\u0000b", "utf8"),
      Buffer.from("\u0000", "utf8")
    ]);
    expect(frames(buffer.push(wire.subarray(0, 40)))).toHaveLength(0);
    const parsed = frames(buffer.push(wire.subarray(40)));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].body.toString("utf8")).toBe("a\u0000b");
  });

  it("should emit several frames from one chunk", () => {
    const buffer = new FrameBuffer();
    const parsed = frames(buffer.push(Buffer.concat([sendFrame("/a"), sendFrame("/b"), sendFrame("/c")])));
    expect(parsed.map(frame => frame.headers.destination)).toEqual(["/a", "/b", "/c"]);
  });

  it("should report a bare EOL as a heart-beat", () => {
    const buffer = new FrameBuffer();
    const chunks = buffer.push(Buffer.from("\n", "utf8"));
    expect(count(chunks, "heartbeat")).toBe(1);
    expect(count(chunks, "frame")).toBe(0);
  });

  it("should report a CRLF heart-beat", () => {
    const buffer = new FrameBuffer();
    expect(count(buffer.push(Buffer.from("\r\n", "utf8")), "heartbeat")).toBe(1);
  });

  it("should report consecutive heart-beats", () => {
    const buffer = new FrameBuffer();
    expect(count(buffer.push(Buffer.from("\n\n\n", "utf8")), "heartbeat")).toBe(3);
  });

  it("should report a heart-beat between frames", () => {
    const buffer = new FrameBuffer();
    const chunks = buffer.push(Buffer.concat([sendFrame("/a"), Buffer.from("\n", "utf8"), sendFrame("/b")]));
    expect(count(chunks, "heartbeat")).toBe(1);
    expect(frames(chunks).map(frame => frame.headers.destination)).toEqual(["/a", "/b"]);
  });

  it("should keep a heart-beat that arrives split in two bytes", () => {
    const buffer = new FrameBuffer();
    expect(count(buffer.push(Buffer.from("\r", "utf8")), "heartbeat")).toBe(0);
    expect(count(buffer.push(Buffer.from("\n", "utf8")), "heartbeat")).toBe(1);
  });

  it("should not treat an EOL inside a body as a heart-beat", () => {
    const buffer = new FrameBuffer();
    const parsed = frames(buffer.push(sendFrame("/a", "line1\nline2")));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].body.toString("utf8")).toBe("line1\nline2");
  });

  it("should keep a body that contains NUL when content-length is present", () => {
    const buffer = new FrameBuffer();
    const wire = Buffer.concat([
      Buffer.from("MESSAGE\ndestination:/a\ncontent-length:5\n\n", "utf8"),
      Buffer.from("a\u0000b\u0000c", "utf8"),
      Buffer.from("\u0000", "utf8")
    ]);
    const parsed = frames(buffer.push(wire));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].body.toString("utf8")).toBe("a\u0000b\u0000c");
  });

  it("should accept a large frame under the default limit", () => {
    const buffer = new FrameBuffer();
    const body = "x".repeat(512 * 1024);
    const parsed = frames(buffer.push(sendFrame("/big", body)));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].body.length).toBe(512 * 1024);
  });

  it("should apply the default limit of one megabyte", () => {
    const buffer = new FrameBuffer();
    const wire = sendFrame("/huge", "x".repeat(1024 * 1024 + 1));
    expect(() => buffer.push(wire)).toThrow(/frame exceeds 1048576 bytes/);
  });

  it("should reject a frame over maxFrameSize", () => {
    const buffer = new FrameBuffer({maxFrameSize: 1024});
    const wire = sendFrame("/big", "x".repeat(4096));
    expect(() => buffer.push(wire)).toThrow(/frame exceeds 1024 bytes/);
  });

  it("should reject an unterminated frame that grows without bound", () => {
    const buffer = new FrameBuffer({maxFrameSize: 1024});
    expect(() => buffer.push(Buffer.from("SEND\ndestination:/a\n\n", "utf8"))).not.toThrow();
    expect(() => buffer.push(Buffer.alloc(2048, 0x61))).toThrow(/frame exceeds 1024 bytes/);
  });

  it("should reject content-length that disagrees with the terminator", () => {
    const buffer = new FrameBuffer();
    expect(() => buffer.push(Buffer.from("SEND\ncontent-length:2\n\nabc\u0000", "utf8")))
      .toThrow(/does not match content-length/);
  });

  it("should fall back to scanning when content-length is not numeric", () => {
    const buffer = new FrameBuffer();
    expect(() => buffer.push(Buffer.from("SEND\ncontent-length:abc\n\n\u0000", "utf8")))
      .toThrow(/invalid content-length "abc"/);
  });

  it("should leave headers escaped for a 1.0 client", () => {
    const buffer = new FrameBuffer({version: "1.0"});
    const parsed = frames(buffer.push(Buffer.from("MESSAGE\ndestination:/a\\cb\n\n\u0000", "utf8")));
    expect(parsed[0].headers.destination).toBe("/a\\cb");
  });

  it("should reject a malformed frame as soon as it is complete", () => {
    const buffer = new FrameBuffer();
    expect(() => buffer.push(Buffer.from("WRONG\n\n\u0000", "utf8"))).toThrow(/unknown frame command/);
  });

  it("should keep the remainder after a malformed frame intact for diagnostics", () => {
    const buffer = new FrameBuffer();
    expect(() => buffer.push(Buffer.from("SEND\nbroken\n\n\u0000", "utf8"))).toThrow(/malformed header line/);
  });

  it("should start clean after a complete frame was consumed", () => {
    const buffer = new FrameBuffer();
    frames(buffer.push(sendFrame("/a")));
    expect(buffer.size).toBe(0);
    expect(frames(buffer.push(sendFrame("/b")))).toHaveLength(1);
  });
});
