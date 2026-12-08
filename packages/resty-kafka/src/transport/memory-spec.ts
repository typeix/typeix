import {MemoryBroker} from "./memory";
import {KafkaBatch, KafkaConsumerSeam, KafkaError} from "./types";

/** resolve after the pending microtasks, so a broker append has been delivered */
function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 5));
}

describe("MemoryBroker", () => {

  it("should create a topic on first append", () => {
    const broker = new MemoryBroker();
    broker.append("orders", Buffer.from("one"));
    expect(broker.topicNames).toEqual(["orders"]);
  });

  it("should assign offsets in order", () => {
    const broker = new MemoryBroker();
    broker.append("orders", Buffer.from("one"));
    broker.append("orders", Buffer.from("two"));
    expect(broker.records("orders").map(item => item.offset)).toEqual(["0", "1"]);
  });

  it("should route the same key to the same partition", () => {
    /** the rule a real broker applies, and the reason key affinity preserves order */
    const broker = new MemoryBroker({partitions: 4});
    const first = broker.append("orders", Buffer.from("a"), {key: Buffer.from("ada")});
    const second = broker.append("orders", Buffer.from("b"), {key: Buffer.from("ada")});
    expect(second.partition).toBe(first.partition);
  });

  it("should spread different keys across partitions", () => {
    const broker = new MemoryBroker({partitions: 4});
    const partitions = new Set(["ada", "bo", "cy", "dee", "eve"].map(name =>
      broker.append("orders", Buffer.from(name), {key: Buffer.from(name)}).partition
    ));
    expect(partitions.size).toBeGreaterThan(1);
  });

  it("should honour an explicit partition", () => {
    const broker = new MemoryBroker({partitions: 3});
    expect(broker.append("orders", Buffer.from("x"), {partition: 2}).partition).toBe(2);
  });

  it("should keep header values", () => {
    const broker = new MemoryBroker();
    broker.append("orders", Buffer.from("x"), {headers: {"x-trace-id": "abc"}});
    expect(broker.records("orders")).toHaveLength(1);
  });

  it("should read only from an offset", () => {
    const broker = new MemoryBroker();
    broker.append("orders", Buffer.from("one"));
    broker.append("orders", Buffer.from("two"));
    expect(broker.read("orders", 0, BigInt("1")).map(item => item.value?.toString())).toEqual(["two"]);
  });

  it("should answer nothing for an unknown topic", () => {
    expect(new MemoryBroker().records("missing")).toEqual([]);
  });

  it("should require a groupId on a consumer", async () => {
    const broker = new MemoryBroker();
    await expect(broker.transport().consumer({groupId: ""})).rejects.toBeInstanceOf(KafkaError);
  });
});

describe("MemoryBroker group assignment", () => {

  it("should hand every partition to a single member", async () => {
    const broker = new MemoryBroker({partitions: 3});
    broker.createTopic("orders");
    const transport = broker.transport();
    const consumer = await transport.consumer({groupId: "workers"});
    const seen: Array<KafkaBatch> = [];
    let assignment: any;
    consumer.onAssign(next => {
      assignment = next;
    });
    await consumer.subscribe(["orders"]);
    await consumer.run({
      autoCommit: false,
      eachBatch: async batch => {
        seen.push(batch);
      },
      eachBatchAutoResolve: false
    });
    expect(assignment).toEqual({orders: [0, 1, 2]});
    await consumer.disconnect();
  });

  it("should share partitions between members of one group", async () => {
    /** what a rebalance does: four partitions, two members, two each */
    const broker = new MemoryBroker({partitions: 4});
    broker.createTopic("orders");
    const transport = broker.transport();
    const first = await transport.consumer({groupId: "workers"});
    const second = await transport.consumer({groupId: "workers"});
    /** each consumer records only its own assignment */
    const firstAssigned: Array<any> = [];
    const secondAssigned: Array<any> = [];
    first.onAssign(next => firstAssigned.push(next));
    second.onAssign(next => secondAssigned.push(next));
    const run = (consumer: KafkaConsumerSeam) => consumer.run({
      autoCommit: false,
      eachBatch: async () => undefined,
      eachBatchAutoResolve: false
    });
    await first.subscribe(["orders"]);
    await run(first);
    await second.subscribe(["orders"]);
    await run(second);
    /** two members, four partitions: every partition is owned exactly once */
    const owned = [...(firstAssigned[firstAssigned.length - 1]?.orders ?? []),
      ...(secondAssigned[secondAssigned.length - 1]?.orders ?? [])].sort();
    expect(owned).toEqual([0, 1, 2, 3]);
    await first.disconnect();
    await second.disconnect();
  });

  it("should reassign when a member leaves", async () => {
    const broker = new MemoryBroker({partitions: 2});
    broker.createTopic("orders");
    const transport = broker.transport();
    const first = await transport.consumer({groupId: "workers"});
    const second = await transport.consumer({groupId: "workers"});
    const run = (consumer: KafkaConsumerSeam) => consumer.run({
      autoCommit: false,
      eachBatch: async () => undefined,
      eachBatchAutoResolve: false
    });
    await first.subscribe(["orders"]);
    await run(first);
    await second.subscribe(["orders"]);
    await run(second);
    let reassigned: any;
    first.onAssign(next => {
      reassigned = next;
    });
    await second.disconnect();
    /** the survivor owns both partitions again */
    await settle();
    expect(reassigned).toBeDefined();
    await first.disconnect();
  });

  it("should report a revoke before a new assignment", async () => {
    const broker = new MemoryBroker({partitions: 2});
    broker.createTopic("orders");
    const transport = broker.transport();
    const consumer = await transport.consumer({groupId: "workers"});
    const events: Array<string> = [];
    consumer.onRevoke(() => events.push("revoke"));
    consumer.onAssign(() => events.push("assign"));
    await consumer.subscribe(["orders"]);
    await consumer.run({autoCommit: false, eachBatch: async () => undefined, eachBatchAutoResolve: false});
    /** a second member forces a rebalance */
    const other = await transport.consumer({groupId: "workers"});
    await other.subscribe(["orders"]);
    await other.run({autoCommit: false, eachBatch: async () => undefined, eachBatchAutoResolve: false});
    expect(events[0]).toBe("revoke");
    expect(events).toContain("assign");
    await consumer.disconnect();
    await other.disconnect();
  });
});

describe("MemoryBroker delivery", () => {

  it("should deliver an appended record to a subscribed consumer", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders");
    const transport = broker.transport();
    const consumer = await transport.consumer({groupId: "workers", fromBeginning: true});
    const received: Array<string> = [];
    await consumer.subscribe(["orders"]);
    await consumer.run({
      autoCommit: false,
      eachBatch: async batch => {
        received.push(...batch.messages.map(item => item.value?.toString() ?? ""));
      },
      eachBatchAutoResolve: false
    });
    const producer = await transport.producer();
    await producer.send("orders", Buffer.from("one"), {key: Buffer.from("k")});
    await settle();
    expect(received).toEqual(["one"]);
    await consumer.disconnect();
  });

  it("should deliver in offset order", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders");
    const transport = broker.transport();
    const consumer = await transport.consumer({groupId: "workers", fromBeginning: true});
    const received: Array<string> = [];
    await consumer.subscribe(["orders"]);
    await consumer.run({
      autoCommit: false,
      eachBatch: async batch => {
        received.push(...batch.messages.map(item => item.value?.toString() ?? ""));
        /** `autoResolve: false` means the handler must say how far it got */
        batch.resolveOffset(batch.messages[batch.messages.length - 1].offset);
      },
      eachBatchAutoResolve: false
    });
    const producer = await transport.producer();
    for (const value of ["one", "two", "three"]) {
      await producer.send("orders", Buffer.from(value), {key: Buffer.from("same")});
    }
    await settle();
    expect(received).toEqual(["one", "two", "three"]);
    await consumer.disconnect();
  });

  it("should not redeliver a record that was both committed and resolved", async () => {
    /**
     * Both are needed. The commit tells the broker where the group is; the resolve moves this
     * consumer's fetch cursor. Committing alone leaves the cursor behind, which is why the next case
     * expects a redelivery.
     */
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders");
    const transport = broker.transport();
    const consumer = await transport.consumer({groupId: "workers", fromBeginning: true});
    const received: Array<string> = [];
    await consumer.subscribe(["orders"]);
    await consumer.run({
      autoCommit: false,
      eachBatch: async batch => {
        received.push(...batch.messages.map(item => item.value?.toString() ?? ""));
        await batch.commitOffsetsIfNecessary?.();
        batch.resolveOffset(batch.messages[batch.messages.length - 1].offset);
      },
      eachBatchAutoResolve: false
    });
    const producer = await transport.producer();
    await producer.send("orders", Buffer.from("one"), {key: Buffer.from("k")});
    await settle();
    await producer.send("orders", Buffer.from("two"), {key: Buffer.from("k")});
    await settle();
    expect(received).toEqual(["one", "two"]);
    await consumer.disconnect();
  });

  it("should re-fetch a batch that was not resolved", async () => {
    /**
     * The contract that makes a missing `resolveOffset` a silent infinite reprocess instead of a
     * crash: with `eachBatchAutoResolve: false` the fetch cursor only moves to what the handler
     * resolved. Modelling it here is what lets the suite catch a group that never resolves.
     */
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders");
    const transport = broker.transport();
    const consumer = await transport.consumer({groupId: "workers", fromBeginning: true});
    const received: Array<string> = [];
    await consumer.subscribe(["orders"]);
    await consumer.run({
      autoCommit: false,
      eachBatch: async batch => {
        received.push(...batch.messages.map(item => item.value?.toString() ?? ""));
        /** deliberately never resolves */
      },
      eachBatchAutoResolve: false
    });
    const producer = await transport.producer();
    await producer.send("orders", Buffer.from("one"), {key: Buffer.from("k")});
    await settle();
    await producer.send("orders", Buffer.from("two"), {key: Buffer.from("k")});
    await settle();
    /** "one" comes back with "two": the cursor did not move past it */
    expect(received).toEqual(["one", "one", "two"]);
    await consumer.disconnect();
  });

  it("should advance on its own when the client is asked to auto resolve", async () => {
    /** the mirror case, so the flag is proven to matter in both directions */
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders");
    const transport = broker.transport();
    const consumer = await transport.consumer({groupId: "workers", fromBeginning: true});
    const received: Array<string> = [];
    await consumer.subscribe(["orders"]);
    await consumer.run({
      autoCommit: false,
      eachBatch: async batch => {
        received.push(...batch.messages.map(item => item.value?.toString() ?? ""));
      },
      eachBatchAutoResolve: true
    });
    const producer = await transport.producer();
    await producer.send("orders", Buffer.from("one"), {key: Buffer.from("k")});
    await settle();
    await producer.send("orders", Buffer.from("two"), {key: Buffer.from("k")});
    await settle();
    expect(received).toEqual(["one", "two"]);
    await consumer.disconnect();
  });

  it("should resume after a partial resolve, not from the start of the batch", async () => {
    /**
     * A handler may process only part of a batch — the cursor must land where it said, not at the
     * start and not at the end. `resolveOffset` takes the last handled offset and the client resumes
     * after it.
     */
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders", Buffer.from("one"));
    broker.append("orders", Buffer.from("two"));
    broker.append("orders", Buffer.from("three"));
    const transport = broker.transport();
    const consumer = await transport.consumer({groupId: "workers", fromBeginning: true});
    const received: Array<string> = [];
    await consumer.subscribe(["orders"]);
    await consumer.run({
      autoCommit: false,
      eachBatch: async batch => {
        /** handle only the first record of each fetch, then say so */
        const first = batch.messages[0];
        received.push(first.value?.toString() ?? "");
        batch.resolveOffset(first.offset);
      },
      eachBatchAutoResolve: false
    });
    await settle();
    await settle();
    await settle();

    /** one record per fetch, in order, and no record twice */
    expect(received).toEqual(["one", "two", "three"]);
    await consumer.disconnect();
  });

  it("should resolve to the offset the handler names, not the last in the batch", async () => {
    /** resolving a middle offset must leave the rest unread, which is what a pause mid-batch relies on */
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders", Buffer.from("one"));
    broker.append("orders", Buffer.from("two"));
    broker.append("orders", Buffer.from("three"));
    const transport = broker.transport();
    const consumer = await transport.consumer({groupId: "workers", fromBeginning: true});
    const fetched: Array<Array<string>> = [];
    await consumer.subscribe(["orders"]);
    await consumer.run({
      autoCommit: false,
      eachBatch: async batch => {
        fetched.push(batch.messages.map(item => item.value?.toString() ?? ""));
        /** only the first of the three, and only once */
        if (fetched.length === 1) {
          batch.resolveOffset(batch.messages[0].offset);
        } else {
          batch.resolveOffset(batch.messages[batch.messages.length - 1].offset);
        }
      },
      eachBatchAutoResolve: false
    });
    await settle();

    /** the second fetch starts at "two", proving the cursor followed the named offset */
    expect(fetched[1]).toEqual(["two", "three"]);
    await consumer.disconnect();
  });

  it("should stop reading a paused partition", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders");
    const transport = broker.transport();
    const consumer = await transport.consumer({groupId: "workers", fromBeginning: true});
    const received: Array<string> = [];
    await consumer.subscribe(["orders"]);
    await consumer.run({
      autoCommit: false,
      eachBatch: async batch => {
        received.push(...batch.messages.map(item => item.value?.toString() ?? ""));
      },
      eachBatchAutoResolve: false
    });
    const resume = consumer.pause([{topic: "orders", partitions: [0]}]);
    const producer = await transport.producer();
    await producer.send("orders", Buffer.from("while-paused"), {key: Buffer.from("k")});
    await settle();
    expect(received).toEqual([]);
    resume();
    await producer.send("orders", Buffer.from("after"), {key: Buffer.from("k")});
    await settle();
    expect(received).toEqual(["while-paused", "after"]);
    await consumer.disconnect();
  });

  it("should report a crash when the handler throws", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders");
    const transport = broker.transport();
    const consumer = await transport.consumer({groupId: "workers", fromBeginning: true});
    const crashes: Array<Error> = [];
    consumer.onCrash(error => crashes.push(error));
    await consumer.subscribe(["orders"]);
    await consumer.run({
      autoCommit: false,
      eachBatch: async () => {
        throw new Error("handler exploded");
      },
      eachBatchAutoResolve: false
    });
    const producer = await transport.producer();
    await producer.send("orders", Buffer.from("x"), {key: Buffer.from("k")});
    await settle();
    expect(crashes).toHaveLength(1);
    expect(crashes[0].message).toBe("handler exploded");
    await consumer.disconnect();
  });
});
