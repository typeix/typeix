import {Kafka} from "kafkajs";
import {KafkaJsTransport} from "./kafkajs";
import {GroupAssignment} from "./types";

/** what the fake client recorded */
const sent: Array<any> = [];
const subscribed: Array<any> = [];
const runOptions: Array<any> = [];
const left: Array<string> = [];
const committed: Array<any> = [];
const seeked: Array<any> = [];
const resumed: Array<any> = [];
const paused: Array<any> = [];
const listeners = new Map<string, (event: any) => void>();

/** a producer double */
const fakeProducer = {
  connect: async () => undefined,
  send: async (record: any) => {
    sent.push(record);
  },
  disconnect: async () => {
    left.push("producer");
  }
};

/** a consumer double */
const fakeConsumer = {
  events: {
    GROUP_JOIN: "consumer.group_join",
    REBALANCING: "consumer.rebalancing",
    CRASH: "consumer.crash"
  },
  on: (name: string, listener: (event: any) => void) => {
    listeners.set(name, listener);
  },
  connect: async () => undefined,
  subscribe: async (options: any) => {
    subscribed.push(options);
  },
  run: async (options: any) => {
    runOptions.push(options);
  },
  pause: (partitions: any) => {
    paused.push(partitions);
  },
  resume: (partitions: any) => {
    resumed.push(partitions);
  },
  commitOffsets: async (offsets: any) => {
    committed.push(offsets);
  },
  seek: (offset: any) => {
    seeked.push(offset);
  },
  disconnect: async () => {
    left.push("consumer");
  }
};

/** an admin double */
const fakeAdmin = {
  connect: async () => undefined,
  listTopics: async () => ["orders.created", "orders.paid"],
  disconnect: async () => undefined
};

/** the client double */
const fakeClient = {
  producer: () => fakeProducer,
  consumer: () => fakeConsumer,
  admin: () => fakeAdmin
} as unknown as Kafka;

/** a transport over the double */
function transport(): KafkaJsTransport {
  return new KafkaJsTransport({brokers: ["localhost:9092"], clientId: "spec", producer: {acks: -1, timeout: 500}}, fakeClient);
}

beforeEach(() => {
  sent.length = 0;
  subscribed.length = 0;
  runOptions.length = 0;
  left.length = 0;
  committed.length = 0;
  seeked.length = 0;
  resumed.length = 0;
  paused.length = 0;
  listeners.clear();
});

describe("KafkaJsTransport producer", () => {

  it("should send the record with its key, headers, partition and the configured acks", async () => {
    const producer = await transport().producer();
    await producer.send("orders.created", Buffer.from("one"), {
      key: Buffer.from("ada"),
      headers: {"x-trace-id": "abc"},
      partition: 2
    });

    expect(sent).toEqual([{
      topic: "orders.created",
      acks: -1,
      timeout: 500,
      messages: [{value: Buffer.from("one"), key: Buffer.from("ada"), headers: {"x-trace-id": "abc"}, partition: 2}]
    }]);
  });

  it("should send a tombstone as a null value", async () => {
    await (await transport().producer()).send("orders.compacted", null, {key: Buffer.from("ada")});
    expect(sent[0].messages[0].value).toBeNull();
  });

  it("should reuse one producer", async () => {
    /** a producer batches across records, so a second instance would defeat it */
    const kafka = transport();
    expect(await kafka.producer()).toBe(await kafka.producer());
  });

  it("should disconnect what it opened", async () => {
    const kafka = transport();
    const producer = await kafka.producer();
    /** the connection is lazy, so the producer has to be used before it can be closed */
    await producer.send("orders.created", Buffer.from("one"));
    const consumer = await kafka.consumer({groupId: "workers"});
    await consumer.subscribe(["orders.created"]);
    await kafka.disconnect();
    expect(left).toEqual(["consumer", "producer"]);
  });
});

describe("KafkaJsTransport topics", () => {

  it("should list the topics of the cluster", async () => {
    expect(await transport().topics()).toEqual(["orders.created", "orders.paid"]);
  });
});

describe("KafkaJsConsumer", () => {

  it("should subscribe with the configured fromBeginning", async () => {
    const consumer = await transport().consumer({groupId: "workers", fromBeginning: true});
    await consumer.subscribe(["orders.created"]);
    expect(subscribed).toEqual([{topics: ["orders.created"], fromBeginning: true}]);
  });

  it("should turn a group join into an assignment", async () => {
    const consumer = await transport().consumer({groupId: "workers"});
    let assignment: GroupAssignment | undefined;
    consumer.onAssign(next => {
      assignment = next;
    });
    listeners.get("consumer.group_join")!({payload: {memberAssignment: {"orders.created": [0, 1]}}});
    expect(assignment).toEqual({"orders.created": [0, 1]});
  });

  it("should turn a rebalancing event into a revoke", async () => {
    const consumer = await transport().consumer({groupId: "workers"});
    let revoked = 0;
    consumer.onRevoke(() => revoked++);
    listeners.get("consumer.rebalancing")!({payload: {groupId: "workers", memberId: "m"}});
    expect(revoked).toBe(1);
  });

  it("should turn a crash event into the error", async () => {
    const consumer = await transport().consumer({groupId: "workers"});
    const crashes: Array<Error> = [];
    consumer.onCrash(error => crashes.push(error));
    const crashed = new Error("boom");
    listeners.get("consumer.crash")!({payload: {error: crashed}});
    expect(crashes).toEqual([crashed]);
  });

  it("should never auto-commit when the caller says not to", async () => {
    const consumer = await transport().consumer({groupId: "workers"});
    await consumer.run({autoCommit: false, eachBatchAutoResolve: false, eachBatch: async () => undefined});
    expect(runOptions[0].autoCommit).toBe(false);
    expect(runOptions[0].eachBatchAutoResolve).toBe(false);
  });

  it("should map a client batch onto the seam, lifting commitOffsetsIfNecessary", async () => {
    const consumer = await transport().consumer({groupId: "workers"});
    let seen: any;
    await consumer.run({
      autoCommit: false,
      eachBatchAutoResolve: false,
      eachBatch: async batch => {
        seen = batch;
      }
    });
    let committedByBatch = false;
    await runOptions[0].eachBatch({
      batch: {
        topic: "orders.created",
        partition: 1,
        highWatermark: "9",
        messages: [{
          offset: "7",
          key: Buffer.from("ada"),
          value: Buffer.from("one"),
          headers: {"x-trace-id": Buffer.from("abc")},
          timestamp: "1700000000000"
        }]
      },
      commitOffsetsIfNecessary: async () => {
        committedByBatch = true;
      }
    });

    expect(seen.topic).toBe("orders.created");
    expect(seen.partition).toBe(1);
    expect(seen.highWatermark).toBe("9");
    expect(seen.messages).toEqual([{
      topic: "orders.created",
      partition: 1,
      offset: "7",
      key: Buffer.from("ada"),
      value: Buffer.from("one"),
      headers: {"x-trace-id": Buffer.from("abc")},
      timestamp: "1700000000000"
    }]);
    await seen.commitOffsetsIfNecessary();
    expect(committedByBatch).toBe(true);
  });

  it("should resume the same partitions it paused", async () => {
    /** kafkajs 2 resumes by topic list, so the seam builds the closure the caller expects */
    const consumer = await transport().consumer({groupId: "workers"});
    const resume = consumer.pause([{topic: "orders.created", partitions: [0]}]);
    resume();
    expect(paused).toEqual([[{topic: "orders.created", partitions: [0]}]]);
    expect(resumed).toEqual([[{topic: "orders.created", partitions: [0]}]]);
  });

  it("should forward a commit and a seek", async () => {
    const consumer = await transport().consumer({groupId: "workers"});
    await consumer.commitOffsets([{topic: "orders.created", partition: 0, offset: "8"}]);
    consumer.seek([{topic: "orders.created", partition: 0, offset: "3"}]);
    expect(committed).toEqual([[{topic: "orders.created", partition: 0, offset: "8"}]]);
    expect(seeked).toEqual([{topic: "orders.created", partition: 0, offset: "3"}]);
  });
});
