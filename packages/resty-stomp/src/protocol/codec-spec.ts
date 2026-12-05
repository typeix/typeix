import {
  StompFrame,
  StompProtocolError,
  escapeHeader,
  parseFrame,
  unescapeHeader,
  writeFrame
} from "./codec";
import {negotiateHeartbeat, negotiateVersion, parseVersions} from "./commands";

function frameOf(command: any, headers: Record<string, string> = {}, body = ""): StompFrame {
  return {command, headers, rawHeaders: Object.entries(headers), body: Buffer.from(body, "utf8")};
}

describe("STOMP command set", () => {

  it("should parse every version a client may offer", () => {
    expect(parseVersions("1.2,1.1,1.0")).toEqual(["1.2", "1.1", "1.0"]);
    expect(parseVersions("1.1, 1.2")).toEqual(["1.1", "1.2"]);
  });

  it("should drop versions this package does not speak", () => {
    expect(parseVersions("2.0,1.1")).toEqual(["1.1"]);
    expect(parseVersions("2.0")).toEqual([]);
  });

  it("should return no versions for an empty or missing header", () => {
    expect(parseVersions("")).toEqual([]);
    expect(parseVersions(undefined)).toEqual([]);
  });

  it("should treat a missing accept-version as a 1.0 client", () => {
    expect(negotiateVersion(undefined)).toBe("1.0");
    expect(negotiateVersion("")).toBe("1.0");
  });

  it("should pick the client's first supported preference", () => {
    expect(negotiateVersion("1.1,1.2")).toBe("1.1");
    expect(negotiateVersion("1.2,1.0")).toBe("1.2");
  });

  it("should refuse a client that offers nothing supported", () => {
    expect(negotiateVersion("2.0")).toBeNull();
  });
});

describe("STOMP heartbeat negotiation", () => {

  it("should report nothing when the client sends no header", () => {
    expect(negotiateHeartbeat([10000, 10000])).toEqual([0, 0]);
    expect(negotiateHeartbeat([10000, 10000], "")).toEqual([0, 0]);
  });

  it("should take the larger interval per direction", () => {
    /** server can send every 10s, client wants one every 5s -> 10s */
    expect(negotiateHeartbeat([10000, 20000], "5000,10000")).toEqual([10000, 20000]);
    /** client wants one every 30s, server sends every 10s -> 30s */
    expect(negotiateHeartbeat([10000, 20000], "5000,30000")).toEqual([30000, 20000]);
  });

  it("should honour a zero on either side as disabled", () => {
    expect(negotiateHeartbeat([0, 0], "1000,1000")).toEqual([0, 0]);
    expect(negotiateHeartbeat([10000, 10000], "0,0")).toEqual([0, 0]);
    expect(negotiateHeartbeat([10000, 10000], "0,5000")).toEqual([10000, 0]);
  });

  it("should ignore a malformed header", () => {
    expect(negotiateHeartbeat([10000, 10000], "abc,def")).toEqual([0, 0]);
    expect(negotiateHeartbeat([10000, 10000], "1000")).toEqual([0, 0]);
  });
});

describe("STOMP header escaping", () => {

  it("should escape every reserved character", () => {
    expect(escapeHeader("a:b")).toBe("a\\cb");
    expect(escapeHeader("a\nb")).toBe("a\\nb");
    expect(escapeHeader("a\rb")).toBe("a\\rb");
    expect(escapeHeader("a\\b")).toBe("a\\\\b");
  });

  it("should be reversible", () => {
    const raw = "a:b\nc\rd\\e";
    expect(unescapeHeader(escapeHeader(raw))).toBe(raw);
  });

  it("should not double-unescape a literal backslash sequence", () => {
    /** "\\n" on the wire means a literal backslash followed by "n", not a newline */
    expect(unescapeHeader("\\\\n")).toBe("\\n");
    expect(unescapeHeader("\\n")).toBe("\n");
  });

  it("should leave a value without escapes untouched", () => {
    expect(unescapeHeader("plain-value")).toBe("plain-value");
  });

  it("should reject an unknown escape sequence", () => {
    expect(() => unescapeHeader("a\\qb")).toThrow(/invalid header escape sequence/);
  });

  it("should reject a header that ends with an escape character", () => {
    expect(() => unescapeHeader("abc\\")).toThrow(/ends with an escape character/);
  });
});

describe("STOMP frame writing", () => {

  it("should write CRLF line endings and a trailing NUL", () => {
    const wire = writeFrame(frameOf("SEND", {destination: "/queue/a"}));
    expect(wire.toString("utf8")).toBe("SEND\r\ndestination:/queue/a\r\n\r\n\u0000");
  });

  it("should escape headers for 1.1 and 1.2", () => {
    const wire = writeFrame(frameOf("SEND", {destination: "/a:b"}), {version: "1.2"});
    expect(wire.toString("utf8")).toContain("destination:/a\\cb");
  });

  it("should not escape headers for 1.0", () => {
    const wire = writeFrame(frameOf("MESSAGE", {destination: "/a:b"}), {version: "1.0"});
    expect(wire.toString("utf8")).toContain("destination:/a:b");
  });

  it("should omit content-length for a plain text body", () => {
    const wire = writeFrame(frameOf("MESSAGE", {destination: "/t"}, "hello"));
    expect(wire.toString("utf8")).not.toContain("content-length");
  });

  it("should add content-length when the body contains a NUL", () => {
    const body = Buffer.from("a\u0000b", "utf8");
    const wire = writeFrame({command: "MESSAGE", headers: {}, rawHeaders: [], body});
    expect(wire.toString("utf8")).toContain("content-length:3");
  });

  it("should add content-length for a body that is not valid utf8", () => {
    const body = Buffer.from([0xff, 0xfe, 0xfd]);
    const wire = writeFrame({command: "MESSAGE", headers: {}, rawHeaders: [], body});
    expect(wire.toString("utf8")).toContain("content-length:3");
  });

  it("should honour an explicit content-length request", () => {
    const wire = writeFrame(frameOf("MESSAGE", {}, "hi"), {contentLength: true});
    expect(wire.toString("utf8")).toContain("content-length:2");
  });

  it("should never emit content-length when disabled", () => {
    const body = Buffer.from("a\u0000b", "utf8");
    const wire = writeFrame({command: "MESSAGE", headers: {}, rawHeaders: [], body}, {contentLength: false});
    expect(wire.toString("utf8")).not.toContain("content-length");
  });

  it("should not duplicate a content-length the caller already set", () => {
    const body = Buffer.from("a\u0000b", "utf8");
    const frame: StompFrame = {
      command: "MESSAGE",
      headers: {"content-length": "3"},
      rawHeaders: [["content-length", "3"]],
      body
    };
    const wire = writeFrame(frame).toString("utf8");
    expect(wire.match(/content-length/g)).toHaveLength(1);
  });

  it("should fall back to the headers record when rawHeaders is absent", () => {
    /** a hand-built frame may only carry the record, so writing must not depend on the list */
    const frame: StompFrame = {command: "MESSAGE", headers: {destination: "/a"}, body: Buffer.from("x")};
    const wire = writeFrame(frame).toString("utf8");
    expect(wire).toContain("destination:/a");
  });
});

describe("STOMP frame parsing", () => {

  it("should parse the frame it just wrote", () => {
    const wire = writeFrame(frameOf("SEND", {destination: "/queue/a", receipt: "42"}, "payload"));
    const parsed = parseFrame(wire);
    expect(parsed.command).toBe("SEND");
    expect(parsed.headers.destination).toBe("/queue/a");
    expect(parsed.headers.receipt).toBe("42");
    expect(parsed.body.toString("utf8")).toBe("payload");
  });

  it("should accept LF line endings", () => {
    const parsed = parseFrame(Buffer.from("SEND\ndestination:/a\n\nbody\u0000", "utf8"));
    expect(parsed.command).toBe("SEND");
    expect(parsed.headers.destination).toBe("/a");
    expect(parsed.body.toString("utf8")).toBe("body");
  });

  it("should accept CRLF line endings", () => {
    const parsed = parseFrame(Buffer.from("SEND\r\ndestination:/a\r\n\r\nbody\u0000", "utf8"));
    expect(parsed.headers.destination).toBe("/a");
    expect(parsed.body.toString("utf8")).toBe("body");
  });

  it("should keep the first value of a repeated header", () => {
    const parsed = parseFrame(Buffer.from("SEND\nx:1\nx:2\n\n\u0000", "utf8"));
    expect(parsed.headers.x).toBe("1");
    expect(parsed.rawHeaders).toEqual([["x", "1"], ["x", "2"]]);
  });

  it("should honour content-length so the body may contain a NUL", () => {
    const wire = Buffer.concat([
      Buffer.from("MESSAGE\ndestination:/a\ncontent-length:3\n\n", "utf8"),
      Buffer.from("a\u0000b", "utf8"),
      Buffer.from("\u0000", "utf8")
    ]);
    const parsed = parseFrame(wire);
    expect(parsed.body.toString("utf8")).toBe("a\u0000b");
  });

  it("should parse a body that contains a colon and newlines", () => {
    const body = "key:value\nsecond line";
    const parsed = parseFrame(writeFrame(frameOf("MESSAGE", {destination: "/a"}, body)));
    expect(parsed.body.toString("utf8")).toBe(body);
  });

  it("should unescape header names and values for 1.2", () => {
    const parsed = parseFrame(Buffer.from("MESSAGE\ndest\\cination:/a\\cb\n\n\u0000", "utf8"));
    expect(parsed.headers["dest:ination"]).toBe("/a:b");
  });

  it("should not unescape for a 1.0 client", () => {
    const parsed = parseFrame(Buffer.from("MESSAGE\ndestination:/a\\cb\n\n\u0000", "utf8"), {version: "1.0"});
    expect(parsed.headers.destination).toBe("/a\\cb");
  });

  it("should reject an unknown command", () => {
    expect(() => parseFrame(Buffer.from("WRONG\n\n\u0000", "utf8"))).toThrow(/unknown frame command "WRONG"/);
  });

  it("should reject a frame with no command at all", () => {
    /** an empty first line is a frame that starts with its header terminator */
    expect(() => parseFrame(Buffer.from("\n\n\u0000", "utf8"))).toThrow(/unknown frame command ""/);
  });

  it("should reject an unterminated header block", () => {
    expect(() => parseFrame(Buffer.from("SEND\ndestination:/a", "utf8"))).toThrow(/not terminated/);
  });

  it("should reject a header line without a colon", () => {
    expect(() => parseFrame(Buffer.from("SEND\nbroken\n\n\u0000", "utf8"))).toThrow(/malformed header line/);
  });

  it("should reject a frame without a NUL terminator", () => {
    expect(() => parseFrame(Buffer.from("SEND\n\nbody", "utf8"))).toThrow(/not terminated by NUL/);
  });

  it("should reject a non numeric content-length", () => {
    expect(() => parseFrame(Buffer.from("SEND\ncontent-length:abc\n\n\u0000", "utf8")))
      .toThrow(/invalid content-length "abc"/);
  });

  it("should reject a body shorter than content-length", () => {
    expect(() => parseFrame(Buffer.from("SEND\ncontent-length:10\n\nab\u0000", "utf8")))
      .toThrow(/shorter than content-length/);
  });

  it("should reject content-length that disagrees with the terminator position", () => {
    expect(() => parseFrame(Buffer.from("SEND\ncontent-length:2\n\nabc\u0000", "utf8")))
      .toThrow(/does not match content-length/);
  });

  it("should report the command on a body error", () => {
    try {
      parseFrame(Buffer.from("SEND\ncontent-length:10\n\nab\u0000", "utf8"));
      throw new Error("expected a protocol error");
    } catch (error) {
      expect(error).toBeInstanceOf(StompProtocolError);
      expect((error as StompProtocolError).command).toBe("SEND");
    }
  });
});
