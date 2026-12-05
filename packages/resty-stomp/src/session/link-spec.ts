import {StompLink} from "./link";
import {StompHub} from "./hub";
import {StompFrame, parseFrame} from "../protocol/codec";

function linkOf(router?: StompHub) {
  const written: Array<Buffer> = [];
  const link = new StompLink({
    id: "s-1",
    version: "1.2",
    writer: wire => written.push(wire),
    router
  });
  return {link, written, frames: () => written.map(wire => parseFrame(wire))};
}

function frameOf(headers: Record<string, string> = {}, body = ""): StompFrame {
  return {command: "SEND", headers, rawHeaders: Object.entries(headers), body: Buffer.from(body, "utf8")};
}

describe("StompLink", () => {

  it("should send a message with a message id", () => {
    const {link, frames} = linkOf();
    const id = link.send("/topic/chat", "hello");
    expect(id).toBe("msg-1");
    const [message] = frames();
    expect(message.command).toBe("MESSAGE");
    expect(message.headers.destination).toBe("/topic/chat");
    expect(message.headers["message-id"]).toBe(id);
    expect(message.body.toString()).toBe("hello");
  });

  it("should encode an object as json", () => {
    const {link, frames} = linkOf();
    link.send("/topic/chat", {text: "hi"});
    expect(JSON.parse(frames()[0].body.toString())).toEqual({text: "hi"});
  });

  it("should keep a buffer body binary", () => {
    const {link, frames} = linkOf();
    link.send("/topic/chat", Buffer.from([0x61, 0x00, 0x62]));
    expect([...frames()[0].body]).toEqual([0x61, 0x00, 0x62]);
  });

  it("should publish through the hub when one is present", () => {
    const hub = new StompHub();
    const received: Array<any> = [];
    hub.subscribe({
      id: "sub",
      sessionId: "s-1",
      destination: "/topic/chat",
      ack: "auto",
      write: frame => received.push(frame)
    });
    const {link, written} = linkOf(hub);
    link.send("/topic/chat", "broadcast");
    expect(written).toHaveLength(0);
    expect(received).toHaveLength(1);
  });

  it("should reply to the frames reply-to", () => {
    const {link, frames} = linkOf();
    const id = link.reply(frameOf({"reply-to": "/topic/replies"}), "answer");
    expect(id).toBe("msg-1");
    expect(frames()[0].headers.destination).toBe("/topic/replies");
  });

  it("should not reply when there is no reply-to", () => {
    const {link, written} = linkOf();
    expect(link.reply(frameOf(), "answer")).toBeUndefined();
    expect(written).toHaveLength(0);
  });

  it("should send a receipt only when one was requested", () => {
    const {link, written, frames} = linkOf();
    link.receipt(frameOf());
    expect(written).toHaveLength(0);
    link.receipt(frameOf({receipt: "r-1"}));
    expect(frames()[0].command).toBe("RECEIPT");
    expect(frames()[0].headers["receipt-id"]).toBe("r-1");
  });

  it("should send ack and nack", () => {
    const {link, frames} = linkOf();
    link.ack("m-1");
    link.nack("m-2");
    expect(frames().map(frame => frame.command)).toEqual(["ACK", "NACK"]);
    expect(frames()[1].headers.id).toBe("m-2");
  });

  it("should send an error and close", () => {
    const {link, frames, written} = linkOf();
    link.error("boom");
    expect(frames()[0].command).toBe("ERROR");
    expect(frames()[0].headers.message).toBe("boom");
    expect(link.open).toBe(false);
    /** nothing may be written after ERROR */
    link.send("/topic/chat", "ignored");
    expect(written).toHaveLength(1);
  });

  it("should stop writing after end", () => {
    const {link, written} = linkOf();
    link.end();
    link.send("/topic/chat", "ignored");
    expect(written).toHaveLength(0);
  });

  it("should track and untrack subscriptions", () => {
    const {link} = linkOf();
    const subscription = link.writerFor({id: "a", sessionId: "s-1", destination: "/topic/chat", ack: "auto"});
    link.track(subscription);
    expect(link.subscriptions).toHaveLength(1);
    expect(link.untrack("a")).toBe(subscription);
    expect(link.untrack("a")).toBeUndefined();
    expect(link.subscriptions).toHaveLength(0);
  });

  it("should write through a tracked subscription", () => {
    const {link, frames} = linkOf();
    const subscription = link.writerFor({id: "a", sessionId: "s-1", destination: "/topic/chat", ack: "auto"});
    subscription.write({
      command: "MESSAGE",
      headers: {destination: "/topic/chat", subscription: "a"},
      body: Buffer.from("hi")
    });
    expect(frames()[0].headers.subscription).toBe("a");
  });

  it("should escape headers for a 1.1 client", () => {
    const {link, written} = linkOf();
    link.setVersion("1.1");
    link.send("/topic/a", "hi");
    expect(written[0].toString()).toContain("destination:/topic/a");
    expect(link.version).toBe("1.1");
  });
});
