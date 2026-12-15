import {createModuleInjector, RootModule} from "@typeix/resty";
import {KafkaConfig} from "../decorators/configuration";
import {KafkaController} from "../decorators/controller";
import {OnKafkaError, Topic} from "../decorators/handlers";
import type {KafkaContext} from "../decorators/params";
import {KafkaBody, KafkaBatch, KafkaContextParam, KafkaFailure, KafkaMessage} from "../decorators/params";
import {getKafkaDefinitions} from "../helpers/discovery";
import {MemoryBroker} from "../transport/memory";
import type {
  KafkaBatch as KafkaBatchShape,
  KafkaMessage as KafkaRecord
} from "../transport/types";
import {
  KafkaConsumerSeam,
  KafkaError,
  KafkaTransport,
  TopicPartitionOffset
} from "../transport/types";
import {KafkaGroup} from "./group";

/** resolve after the pending microtasks, so a delivery had a chance to happen */
function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 5));
}

/** every body a handler received, in order */
const handled: Array<string> = [];
/** every failure an `@OnKafkaError` hook saw */
const observed: Array<string> = [];
/** how many commits had happened when the handler ran */
const commitsAtCall: Array<number> = [];

@KafkaController({groupId: "delivery", fromBeginning: true})
class FlakyController {
  private failures = 0;

  @Topic("orders.created")
  async handle(@KafkaBody() body: unknown): Promise<void> {
    commitsAtCall.push(commits.length);
    handled.push(String(body));
    if (this.failures < Failures.remaining) {
      this.failures++;
      throw new Error(`transient failure ${this.failures}`);
    }
  }

  @OnKafkaError()
  async failed(@KafkaFailure() error: Error, @KafkaMessage() record: KafkaRecord): Promise<void> {
    observed.push(`${record.offset}:${error.message}`);
  }
}

/** how many times the flaky handler should fail before succeeding */
const Failures = {remaining: 0};

@KafkaController({groupId: "permanent", fromBeginning: true})
class PermanentController {
  @Topic("orders.created")
  async handle(@KafkaBody() body: unknown): Promise<void> {
    handled.push(String(body));
    throw new KafkaError("this will never work", false);
  }

  @OnKafkaError()
  async failed(@KafkaFailure() error: Error): Promise<void> {
    observed.push(error.message);
  }
}

/** fails only for the payload named in `Poison.value`, so records before it really succeed */
@KafkaController({groupId: "poison", fromBeginning: true})
class PoisonController {
  @Topic("orders.created")
  async handle(@KafkaBody() body: unknown): Promise<void> {
    handled.push(String(body));
    if (String(body) === Poison.value) {
      throw new KafkaError("this record is poison", false);
    }
  }
}

const Poison = {value: "boom"};

@KafkaController({groupId: "manual", fromBeginning: true})
class ManualController {
  @Topic("orders.created")
  async handle(@KafkaBody() body: unknown, @KafkaContextParam() context: KafkaContext): Promise<void> {
    handled.push(String(body));
    await context.commitOffsets();
  }
}

@KafkaController({groupId: "batch-end", fromBeginning: true})
class BatchEndController {
  @Topic("orders.created", {batch: true})
  async handle(@KafkaBatch() batch: KafkaBatchShape): Promise<void> {
    handled.push(`${batch.messages.length} in a batch`);
  }
}

/**
 * A transport that records the commits a group makes.
 *
 * The commit strategy is only observable at the seam — the broker has no group-wide offset store in
 * memory — so the spec wraps the transport rather than reaching into the consumer.
 *
 * @param transport the real transport
 */
function instrumented(transport: KafkaTransport): {transport: KafkaTransport; commits: Array<TopicPartitionOffset>} {
  return {
    commits,
    transport: {
      producer: () => transport.producer(),
      topics: () => transport.topics(),
      disconnect: () => transport.disconnect(),
      consumer: async (config): Promise<KafkaConsumerSeam> => {
        const inner = await transport.consumer(config);
        return {
          subscribe: topics => inner.subscribe(topics),
          run: options => inner.run(options),
          pause: partitions => inner.pause(partitions),
          seek: offsets => inner.seek(offsets),
          disconnect: () => inner.disconnect(),
          onAssign: listener => inner.onAssign(listener),
          onRevoke: listener => inner.onRevoke(listener),
          onCrash: listener => inner.onCrash(listener),
          commitOffsets: async offsets => {
            commits.push(...offsets);
            await inner.commitOffsets(offsets);
          }
        };
      }
    }
  };
}

const commits: Array<TopicPartitionOffset> = [];

/**
 * Start a group over the broker, recording its commits.
 * @param controllers the controllers
 * @param broker the broker
 * @param options group name, configuration, crash sink
 */
async function start(
  controllers: Array<Function>,
  broker: MemoryBroker,
  options: {groupId: string; config?: Partial<KafkaConfig>; onCrash?(error: Error): void}
): Promise<KafkaGroup> {
  @RootModule({shared_providers: [], controllers})
  class Application {
  }
  const {moduleInjector} = await createModuleInjector(Application);
  const definitions = getKafkaDefinitions(moduleInjector).filter(item => item.groupId === options.groupId);
  const recording = instrumented(broker.transport());
  const group = new KafkaGroup(options.groupId, definitions, {
    moduleInjector,
    transport: recording.transport,
    config: {deserializer: "buffer", ...(options.config ?? {})},
    ...(options.onCrash === undefined ? {} : {onCrash: options.onCrash})
  });
  await group.start(await recording.transport.topics());
  return group;
}

beforeEach(() => {
  handled.length = 0;
  observed.length = 0;
  commits.length = 0;
  commitsAtCall.length = 0;
  Failures.remaining = 0;
});

describe("fetch cursor", () => {
  /**
   * The group runs with `eachBatchAutoResolve: false`, so nothing advances the client's fetch cursor
   * unless it resolves. A missing resolve is invisible: the commit still reaches the broker, so the
   * committed offset advances, lag reads 0 and no error is logged — while every record is fetched and
   * handled again.
   */
  for (const commit of ["after-success", "batch-end", "manual"] as Array<"after-success" | "batch-end" | "manual">) {
    it(`should not reprocess records with commit: "${commit}"`, async () => {
      handled.length = 0;
      const broker = new MemoryBroker({partitions: 1});
      broker.createTopic("orders.created");
      const group = await start([FlakyController], broker, {groupId: "delivery", config: {commit}});

      const producer = await broker.transport().producer();
      await producer.send("orders.created", Buffer.from("one"));
      await settle();
      await producer.send("orders.created", Buffer.from("two"));
      await settle();

      /** each record exactly once, in order */
      expect(handled).toEqual(["one", "two"]);
      await group.stop();
    });
  }

  it("should resolve the partial progress before a stop-the-world failure", async () => {
    /**
     * A record that throws past `withRetry` with `deadLetter: false` stops the consumer. Records
     * dispatched before it must stay resolved: the restart replays from the last commit, and
     * re-resolving an already handled record cannot happen because the cursor moved past it.
     */
    handled.length = 0;
    const crashes: Array<Error> = [];
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("ok-1"));
    broker.append("orders.created", Buffer.from("boom"));
    broker.append("orders.created", Buffer.from("ok-2"));
    const group = await start([PoisonController], broker, {
      groupId: "poison",
      config: {retry: {attempts: 0}, deadLetter: false},
      onCrash: error => crashes.push(error)
    });
    await settle();

    /** the consumer stopped at the poison record, so "ok-2" was never reached */
    expect(handled).toEqual(["ok-1", "boom"]);
    expect(crashes).toHaveLength(1);
    /** "ok-1" is committed; the poison record is not, so a restart replays it rather than losing it */
    expect(commits.map(item => item.offset)).toEqual(["1"]);
    await group.stop();
  });

  it("should resolve past a dead-lettered record so the partition keeps moving", async () => {
    /** dead-lettering is the other failure path: the record is moved aside and the batch continues */
    handled.length = 0;
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("bad"));
    const group = await start([PermanentController], broker, {
      groupId: "permanent",
      config: {retry: {attempts: 0}, deadLetter: true}
    });
    await settle();
    await settle();

    /** handler ran once and was not re-delivered: the batch resolved past it */
    expect(handled).toEqual(["bad"]);
    expect(broker.records("orders.created.dlt")).toHaveLength(1);
    await group.stop();
  });

  it("should resolve past a payload that cannot be decoded", async () => {
    /** decoding fails before the handler, so the only way it is not redelivered is a resolve */
    handled.length = 0;
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("{oops"));
    const group = await start([FlakyController], broker, {
      groupId: "delivery",
      config: {deserializer: "json", retry: {attempts: 0}}
    });
    await settle();
    await settle();

    expect(handled).toEqual([]);
    expect(broker.records("orders.created.dlt")).toHaveLength(1);
    await group.stop();
  });

  it("should keep the cursor when the consumer stops mid-batch", async () => {
    /** stop() must not resolve what was never handled */
    handled.length = 0;
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"));
    const group = await start([FlakyController], broker, {groupId: "delivery"});
    await settle();
    await group.stop();
    expect(handled).toEqual(["one"]);
    expect(group.health().partitions[0].handledOffset).toBe("0");
  });

  it("should not reprocess a batch handler's records", async () => {
    handled.length = 0;
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    const group = await start([BatchEndController], broker, {groupId: "batch-end", config: {commit: "batch-end"}});

    const producer = await broker.transport().producer();
    await producer.send("orders.created", Buffer.from("one"));
    await settle();
    await producer.send("orders.created", Buffer.from("two"));
    await settle();

    /** one batch per fetch, and the second fetch must start after the first */
    expect(handled).toEqual(["1 in a batch", "1 in a batch"]);
    await group.stop();
  });
});

describe("commit strategies", () => {

  it("should commit after the handler returned for after-success", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    const group = await start([FlakyController], broker, {groupId: "delivery"});
    await (await broker.transport().producer()).send("orders.created", Buffer.from("one"));
    await settle();

    /** nothing was committed while the handler was running */
    expect(commitsAtCall).toEqual([0]);
    expect(commits).toEqual([{topic: "orders.created", partition: 0, offset: "1"}]);
    await group.stop();
  });

  it("should commit once per record for after-success", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"));
    broker.append("orders.created", Buffer.from("two"));
    broker.append("orders.created", Buffer.from("three"));
    const group = await start([FlakyController], broker, {groupId: "delivery"});
    await settle();

    expect(commits.map(item => item.offset)).toEqual(["1", "2", "3"]);
    await group.stop();
  });

  it("should commit once for the whole batch with batch-end", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"));
    broker.append("orders.created", Buffer.from("two"));
    broker.append("orders.created", Buffer.from("three"));
    const group = await start([BatchEndController], broker, {groupId: "batch-end", config: {commit: "batch-end"}});
    await settle();

    expect(handled).toHaveLength(1);
    expect(commits.map(item => item.offset)).toEqual(["3"]);
    await group.stop();
  });

  it("should not commit at all with manual", async () => {
    /** the handler owns the commit, and this one never makes it */
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"));
    const group = await start([FlakyController], broker, {groupId: "delivery", config: {commit: "manual"}});
    await settle();
    expect(handled).toEqual(["one"]);
    expect(commits).toEqual([]);
    await group.stop();
  });

  it("should let a manual handler commit through its context", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"));
    const group = await start([ManualController], broker, {groupId: "manual", config: {commit: "manual"}});
    await settle();
    expect(commits).toEqual([{topic: "orders.created", partition: 0, offset: "1"}]);
    await group.stop();
  });
});

describe("retry", () => {

  it("should retry a transient failure and then succeed", async () => {
    Failures.remaining = 2;
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"));
    const group = await start([FlakyController], broker, {
      groupId: "delivery",
      config: {retry: {attempts: 3, backoff: {initial: 1, max: 1, factor: 1}}}
    });
    await settle();

    expect(handled).toEqual(["one", "one", "one"]);
    expect(observed).toEqual([]);
    expect(broker.records("orders.created.dlt")).toEqual([]);
    await group.stop();
  });

  it("should dead-letter a record after the retries are spent", async () => {
    Failures.remaining = 10;
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"));
    const group = await start([FlakyController], broker, {
      groupId: "delivery",
      config: {retry: {attempts: 2, backoff: {initial: 1, max: 1, factor: 1}}}
    });
    await settle();

    /** three tries for two retries, then the dead-letter topic */
    expect(handled).toHaveLength(3);
    expect(broker.records("orders.created.dlt").map(item => item.value)).toEqual(["one"]);
    /** the offset moved past the record, so the partition is not blocked */
    expect(commits).toEqual([{topic: "orders.created", partition: 0, offset: "1"}]);
    await group.stop();
  });

  it("should not retry a non-retryable failure", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"));
    const group = await start([PermanentController], broker, {
      groupId: "permanent",
      config: {retry: {attempts: 5, backoff: {initial: 1, max: 1, factor: 1}}}
    });
    await settle();

    expect(handled).toHaveLength(1);
    expect(observed).toEqual(["this will never work"]);
    expect(broker.records("orders.created.dlt")).toHaveLength(1);
    await group.stop();
  });

  it("should dead-letter a payload that cannot be decoded without calling the handler", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("{oops"));
    const group = await start([FlakyController], broker, {
      groupId: "delivery",
      config: {deserializer: "json", retry: {attempts: 3, backoff: {initial: 1, max: 1, factor: 1}}}
    });
    await settle();

    expect(handled).toEqual([]);
    expect(broker.records("orders.created.dlt")).toHaveLength(1);
    expect(observed).toHaveLength(1);
    expect(observed[0]).toContain("payload is not valid JSON");
    await group.stop();
  });
});

describe("dead letters", () => {

  it("should keep the key, the original headers and the failure metadata", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"), {key: Buffer.from("ada"), headers: {"x-trace-id": "abc"}});
    const group = await start([PermanentController], broker, {
      groupId: "permanent",
      config: {retry: {attempts: 0}}
    });
    await settle();

    const [record] = broker.read("orders.created.dlt", 0, BigInt("0"));
    expect(record.key?.toString()).toBe("ada");
    expect(record.value?.toString()).toBe("one");
    expect(record.headers["x-trace-id"]).toBe("abc");
    expect(record.headers["kafka-dlt-original-topic"]).toBe("orders.created");
    expect(record.headers["kafka-dlt-original-partition"]).toBe("0");
    expect(record.headers["kafka-dlt-original-offset"]).toBe("0");
    expect(record.headers["kafka-dlt-error"]).toBe("this will never work");
    expect(record.headers["kafka-dlt-error-class"]).toBe("KafkaError");
    await group.stop();
  });

  it("should publish to a configured topic instead of the suffix", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"));
    const group = await start([PermanentController], broker, {
      groupId: "permanent",
      config: {retry: {attempts: 0}, deadLetter: "failures"}
    });
    await settle();

    expect(broker.records("failures")).toHaveLength(1);
    expect(broker.records("orders.created.dlt")).toEqual([]);
    await group.stop();
  });

  it("should stop the consumer instead of dropping the record when dead-lettering is off", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"));
    const crashes: Array<Error> = [];
    const group = await start([PermanentController], broker, {
      groupId: "permanent",
      config: {retry: {attempts: 0}, deadLetter: false},
      onCrash: error => crashes.push(error)
    });
    await settle();

    expect(broker.records("orders.created.dlt")).toEqual([]);
    /** nothing was committed, so a restart replays the record rather than losing it */
    expect(commits).toEqual([]);
    expect(crashes).toHaveLength(1);
    expect(crashes[0].message).toBe("this will never work");
    await group.stop();
  });
});
