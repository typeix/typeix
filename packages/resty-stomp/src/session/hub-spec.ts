import {StompHub} from "./hub";
import {Subscription} from "./link";

function subscriber(id: string, destination: string, ack: "auto" | "client" | "client-individual" = "auto", sessionId = "s-1") {
  const received: Array<any> = [];
  const subscription: Subscription = {
    id,
    sessionId,
    destination,
    ack,
    write: frame => received.push(frame)
  };
  return {subscription, received};
}

describe("StompHub routing", () => {

  it("should route by prefix", () => {
    const hub = new StompHub();
    expect(hub.isQueue("/queue/jobs")).toBe(true);
    expect(hub.isQueue("/topic/chat")).toBe(false);
  });

  it("should match the prefix on a path boundary only", () => {
    const hub = new StompHub();
    expect(hub.isQueue("/queue")).toBe(true);
    expect(hub.isQueue("/queue/jobs")).toBe(true);
    /** a destination that merely starts with the same characters is a topic */
    expect(hub.isQueue("/queues/report")).toBe(false);
  });

  it("should honour a custom prefix", () => {
    const hub = new StompHub({queuePrefix: "/jobs", topicPrefix: "/events"});
    expect(hub.isQueue("/jobs/one")).toBe(true);
    expect(hub.isQueue("/queue/one")).toBe(false);
  });

  describe("topics", () => {

    it("should deliver to every subscriber", () => {
      const hub = new StompHub();
      const first = subscriber("a", "/topic/chat");
      const second = subscriber("b", "/topic/chat");
      hub.subscribe(first.subscription);
      hub.subscribe(second.subscription);
      hub.publish("/topic/chat", "hello");
      expect(first.received).toHaveLength(1);
      expect(second.received).toHaveLength(1);
      expect(second.received[0].headers.destination).toBe("/topic/chat");
      expect(second.received[0].headers.subscription).toBe("b");
    });

    it("should match a wildcard subscription", () => {
      const hub = new StompHub();
      const all = subscriber("all", "/topic/**");
      hub.subscribe(all.subscription);
      hub.publish("/topic/a", "one");
      hub.publish("/topic/a/b", "two");
      expect(all.received).toHaveLength(2);
    });

    it("should not deliver to a non matching subscription", () => {
      const hub = new StompHub();
      const other = subscriber("x", "/topic/other");
      hub.subscribe(other.subscription);
      hub.publish("/topic/chat", "hello");
      expect(other.received).toHaveLength(0);
    });

    it("should not retain a topic message for a later subscriber", () => {
      const hub = new StompHub();
      hub.publish("/topic/chat", "before");
      const late = subscriber("late", "/topic/chat");
      hub.subscribe(late.subscription);
      expect(late.received).toHaveLength(0);
    });

    it("should encode an object body as json", () => {
      const hub = new StompHub();
      const sub = subscriber("a", "/topic/chat");
      hub.subscribe(sub.subscription);
      hub.publish("/topic/chat", {text: "hi"});
      expect(JSON.parse(sub.received[0].body.toString())).toEqual({text: "hi"});
    });

    it("should keep a buffer body binary", () => {
      const hub = new StompHub();
      const sub = subscriber("a", "/topic/chat");
      hub.subscribe(sub.subscription);
      hub.publish("/topic/chat", Buffer.from([0x61, 0x00, 0x62]));
      expect([...sub.received[0].body]).toEqual([0x61, 0x00, 0x62]);
    });

    it("should stop delivering after unsubscribe", () => {
      const hub = new StompHub();
      const sub = subscriber("a", "/topic/chat");
      hub.subscribe(sub.subscription);
      hub.unsubscribe(sub.subscription);
      hub.publish("/topic/chat", "hello");
      expect(sub.received).toHaveLength(0);
    });
  });

  describe("queues", () => {

    it("should retain a message until a subscriber arrives", () => {
      const hub = new StompHub();
      hub.publish("/queue/jobs", "job-1");
      expect(hub.stats("/queue/jobs").pending).toBe(1);
      const sub = subscriber("a", "/queue/jobs");
      hub.subscribe(sub.subscription);
      expect(sub.received).toHaveLength(1);
      expect(sub.received[0].body.toString()).toBe("job-1");
    });

    it("should round robin between subscribers", () => {
      const hub = new StompHub();
      const first = subscriber("a", "/queue/jobs", "auto", "s-1");
      const second = subscriber("b", "/queue/jobs", "auto", "s-2");
      hub.subscribe(first.subscription);
      hub.subscribe(second.subscription);
      hub.publish("/queue/jobs", "one");
      hub.publish("/queue/jobs", "two");
      expect(first.received).toHaveLength(1);
      expect(second.received).toHaveLength(1);
    });

    it("should keep a client ack message in flight", () => {
      const hub = new StompHub();
      const sub = subscriber("a", "/queue/jobs", "client-individual");
      hub.subscribe(sub.subscription);
      hub.publish("/queue/jobs", "job-1");
      expect(hub.stats("/queue/jobs").inFlight).toBe(1);
      expect(hub.stats("/queue/jobs").pending).toBe(0);
    });

    it("should remove a message on ack", () => {
      const hub = new StompHub();
      const sub = subscriber("a", "/queue/jobs", "client-individual");
      hub.subscribe(sub.subscription);
      hub.publish("/queue/jobs", "job-1");
      const id = sub.received[0].headers["message-id"];
      expect(hub.ack("a", id)).toBe(true);
      expect(hub.stats("/queue/jobs").inFlight).toBe(0);
    });

    it("should redeliver a message on nack", () => {
      const hub = new StompHub();
      const sub = subscriber("a", "/queue/jobs", "client-individual");
      hub.subscribe(sub.subscription);
      hub.publish("/queue/jobs", "job-1");
      const id = sub.received[0].headers["message-id"];
      expect(hub.nack("a", id)).toBe(true);
      expect(sub.received).toHaveLength(2);
      expect(sub.received[1].headers.redelivered).toBe("true");
    });

    it("should redeliver to the next subscriber after a disconnect", () => {
      const hub = new StompHub();
      const first = subscriber("a", "/queue/jobs", "client-individual", "s-1");
      hub.subscribe(first.subscription);
      hub.publish("/queue/jobs", "job-1");
      expect(first.received).toHaveLength(1);
      hub.closeSession("s-1");
      const second = subscriber("b", "/queue/jobs", "auto", "s-2");
      hub.subscribe(second.subscription);
      expect(second.received).toHaveLength(1);
      expect(second.received[0].headers.redelivered).toBe("true");
    });

    it("should ignore an ack from the wrong subscription", () => {
      const hub = new StompHub();
      const sub = subscriber("a", "/queue/jobs", "client-individual");
      hub.subscribe(sub.subscription);
      hub.publish("/queue/jobs", "job-1");
      const id = sub.received[0].headers["message-id"];
      expect(hub.ack("other", id)).toBe(false);
      expect(hub.stats("/queue/jobs").inFlight).toBe(1);
    });

    it("should ignore an unknown ack", () => {
      const hub = new StompHub();
      expect(hub.ack("a", "missing")).toBe(false);
      expect(hub.nack("a", "missing")).toBe(false);
    });

    it("should respect maxInFlight and leave the rest pending", () => {
      const hub = new StompHub({maxInFlight: 1});
      const sub = subscriber("a", "/queue/jobs", "client-individual");
      hub.subscribe(sub.subscription);
      hub.publish("/queue/jobs", "one");
      hub.publish("/queue/jobs", "two");
      expect(sub.received).toHaveLength(1);
      expect(hub.stats("/queue/jobs").pending).toBe(1);
    });

    it("should reject a message when the queue is full", () => {
      const hub = new StompHub({maxQueueDepth: 1});
      hub.publish("/queue/jobs", "one");
      expect(() => hub.publish("/queue/jobs", "two")).toThrow(/is full/);
    });

    it("should drop the oldest message when configured to", () => {
      const hub = new StompHub({maxQueueDepth: 1, queueOverflow: "drop-oldest"});
      hub.publish("/queue/jobs", "one");
      hub.publish("/queue/jobs", "two");
      const sub = subscriber("a", "/queue/jobs");
      hub.subscribe(sub.subscription);
      expect(sub.received[0].body.toString()).toBe("two");
    });

    it("should stop delivering to a disconnected subscriber", () => {
      const hub = new StompHub();
      const sub = subscriber("a", "/queue/jobs", "auto", "s-1");
      hub.subscribe(sub.subscription);
      hub.closeSession("s-1");
      hub.publish("/queue/jobs", "after");
      expect(sub.received).toHaveLength(0);
      expect(hub.stats("/queue/jobs").pending).toBe(1);
    });
  });

  it("should report topic statistics", () => {
    const hub = new StompHub();
    const sub = subscriber("a", "/topic/chat");
    hub.subscribe(sub.subscription);
    expect(hub.stats("/topic/chat")).toEqual({pending: 0, inFlight: 0, subscribers: 1});
  });
});
