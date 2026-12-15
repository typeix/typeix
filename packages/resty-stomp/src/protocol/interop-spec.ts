const {FrameImpl, Parser}: any = require("@stomp/stompjs");
import {FrameBuffer} from "./buffer";
import {StompFrame, parseFrame, writeFrame} from "./codec";

/**
 * These specs exist because a protocol implementation tested only against itself proves very little.
 * `@stomp/stompjs` is the reference client, so both directions are checked: frames it serializes are
 * read by this package, and frames this package writes are read by its parser.
 */
function fromStompjs(command: string, headers: Record<string, string>, body: string, escape = true): string {
  return new FrameImpl({
    command,
    headers,
    body,
    binaryBody: undefined as any,
    escapeHeaderValues: escape,
    skipContentLengthHeader: false
  }).serialize() as string;
}

/**
 * stompjs hands back headers as a pair list and puts a body that came with `content-length` into
 * `binaryBody`, so both are normalized here instead of in every assertion.
 */
function normalize(received: any): {command: string; headers: Record<string, string>; text: string} {
  return {
    command: received.command,
    headers: Object.fromEntries(received.headers as Array<[string, string]>),
    text: received.binaryBody === undefined ?
      (received.body ?? "") :
      Buffer.from(received.binaryBody).toString("utf8")
  };
}

function readWithStompjs(wire: Buffer): Array<{command: string; headers: Record<string, string>; text: string}> {
  const received: Array<any> = [];
  const parser = new Parser(frame => received.push(frame), () => undefined);
  parser.parseChunk(wire.toString("utf8"));
  return received.map(normalize);
}

describe("interop with @stomp/stompjs", () => {

  it("should read a SEND frame serialized by stompjs", () => {
    const wire = fromStompjs("SEND", {destination: "/queue/a", receipt: "1"}, "hello");
    const parsed = parseFrame(Buffer.from(wire, "utf8"));
    expect(parsed.command).toBe("SEND");
    expect(parsed.headers.destination).toBe("/queue/a");
    expect(parsed.headers.receipt).toBe("1");
    expect(parsed.body.toString("utf8")).toBe("hello");
  });

  it("should read a stompjs SUBSCRIBE frame through the stream buffer", () => {
    const wire = fromStompjs("SUBSCRIBE", {id: "sub-0", destination: "/topic/chat", ack: "client"}, "");
    const buffer = new FrameBuffer();
    const chunks = buffer.push(Buffer.from(wire, "utf8"));
    const frames = chunks.filter(chunk => chunk.kind === "frame") as Array<{frame: StompFrame}>;
    expect(frames).toHaveLength(1);
    expect(frames[0].frame.headers.ack).toBe("client");
    expect(frames[0].frame.headers.id).toBe("sub-0");
  });

  it("should read a stompjs frame that escapes a header value", () => {
    const wire = fromStompjs("SEND", {destination: "/a:b", receipt: "x\ny"}, "body");
    const parsed = parseFrame(Buffer.from(wire, "utf8"));
    expect(parsed.headers.destination).toBe("/a:b");
    expect(parsed.headers.receipt).toBe("x\ny");
  });

  it("should be read by the stompjs parser", () => {
    const wire = writeFrame({
      command: "MESSAGE",
      headers: {destination: "/topic/chat", "message-id": "7"},
      body: Buffer.from("hi there", "utf8")
    });
    const received = readWithStompjs(wire);
    expect(received).toHaveLength(1);
    expect(received[0].command).toBe("MESSAGE");
    expect(received[0].headers.destination).toBe("/topic/chat");
    expect(received[0].headers["message-id"]).toBe("7");
  });

  it("should round-trip a body through both implementations", () => {
    const body = "line one\nline two: with a colon";
    const wire = writeFrame({
      command: "MESSAGE",
      headers: {destination: "/topic/chat"},
      body: Buffer.from(body, "utf8")
    });
    const received = readWithStompjs(wire);
    expect(received).toHaveLength(1);
    expect(received[0].text).toBe(body);
  });

  it("should round-trip a frame from stompjs through this package and back", () => {
    const original = fromStompjs("SEND", {destination: "/topic/chat"}, "round trip");
    const parsed = parseFrame(Buffer.from(original, "utf8"));
    const again = readWithStompjs(writeFrame(parsed));
    expect(again).toHaveLength(1);
    expect(again[0].command).toBe("SEND");
    expect(again[0].headers.destination).toBe("/topic/chat");
    expect(again[0].text).toBe("round trip");
  });
});
