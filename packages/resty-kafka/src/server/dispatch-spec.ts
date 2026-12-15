import {createModuleInjector, RootModule} from "@typeix/resty";
import {Injectable} from "@typeix/di";
import {KafkaConfiguration} from "../decorators/configuration";
import {KafkaController} from "../decorators/controller";
import {Topic} from "../decorators/handlers";
import type {
  KafkaContext
} from "../decorators/params";
import {
  KafkaBatch,
  KafkaBody,
  KafkaContextParam,
  KafkaHeader,
  KafkaHeaders,
  KafkaKey,
  KafkaMessage,
  KafkaOffset,
  KafkaPartition,
  KafkaTimestamp
} from "../decorators/params";
import {getKafkaDefinitions} from "../helpers/discovery";
import {MemoryBroker} from "../transport/memory";
import type {KafkaBatch as KafkaBatchShape, KafkaMessage as KafkaRecord} from "../transport/types";
import {KafkaGroup} from "./group";

/** resolve after the pending microtasks, so a delivery had a chance to happen */
function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 5));
}

/** one entry per handler invocation, holding the arguments it received */
const calls: Array<Array<any>> = [];

@Injectable()
class Pricing {
  rate(): number {
    return 21;
  }
}

@KafkaController({groupId: "dispatch", fromBeginning: true, providers: [Pricing]})
class EverythingController {
  constructor(private readonly pricing: Pricing) {
  }

  @Topic("orders.created")
  async handle(
    @KafkaBody() body: unknown,
    @KafkaKey() key: any,
    @KafkaHeaders() headers: any,
    @KafkaHeader("x-trace-id") trace: any,
    @KafkaHeader("x-missing") missing: any,
    @KafkaPartition() partition: number,
    @KafkaOffset() offset: string,
    @KafkaTimestamp() timestamp: string,
    @KafkaMessage() message: KafkaRecord,
    @KafkaContextParam() context: KafkaContext
  ): Promise<void> {
    calls.push([body, key, headers, trace, missing, partition, offset, timestamp, message, context, this.pricing.rate()]);
  }

  @Topic("orders.archived", {batch: true})
  async archived(@KafkaBatch() batch: KafkaBatchShape, @KafkaContextParam() context: KafkaContext): Promise<void> {
    calls.push([batch, context]);
  }

  @Topic("orders.*")
  async pattern(@KafkaBody() body: unknown): Promise<void> {
    calls.push(["pattern", body]);
  }
}

@KafkaConfiguration({brokers: ["localhost:9092"]})
@RootModule({shared_providers: [], controllers: [EverythingController]})
class Application {
}

/**
 * Start the group of {@link Application} over the broker.
 * @param broker the broker
 */
async function start(broker: MemoryBroker): Promise<KafkaGroup> {
  const {moduleInjector} = await createModuleInjector(Application);
  const definitions = getKafkaDefinitions(moduleInjector);
  const transport = broker.transport();
  const group = new KafkaGroup("dispatch", definitions, {
    moduleInjector,
    transport,
    config: {deserializer: "json"}
  });
  await group.start(await transport.topics());
  return group;
}

beforeEach(() => {
  calls.length = 0;
});

describe("handler arguments", () => {

  it("should deliver the decoded body and every record field", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    const group = await start(broker);
    const producer = await broker.transport().producer();
    await producer.send("orders.created", Buffer.from('{"id":7}'), {
      key: Buffer.from("ada"),
      headers: {"x-trace-id": "abc"}
    });
    await settle();

    const [body, key, headers, trace, missing, partition, offset, timestamp, message, context, rate] = calls[0];
    expect(body).toEqual({id: 7});
    expect(key).toBe("ada");
    expect(headers).toEqual({"x-trace-id": "abc"});
    expect(trace).toBe("abc");
    /** a header the producer did not send is `undefined`, not a failed dispatch */
    expect(missing).toBeUndefined();
    expect(partition).toBe(0);
    expect(offset).toBe("0");
    expect(timestamp).toMatch(/^\d+$/);
    expect(message.value).toEqual(Buffer.from('{"id":7}'));
    expect(context.topic).toBe("orders.created");
    expect(context.partition).toBe(0);
    expect(context.offset).toBe("0");
    expect(context.attempt).toBe(1);
    /** a service listed in `providers` resolves from the partition injector */
    expect(rate).toBe(21);
    await group.stop();
  });

  it("should give the key as undefined when the producer sent none", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    const group = await start(broker);
    await (await broker.transport().producer()).send("orders.created", Buffer.from("{}"));
    await settle();
    expect(calls[0][1]).toBeUndefined();
    await group.stop();
  });

  it("should pass a tombstone through as null", async () => {
    /** a delete marker is a valid payload; only malformed JSON is a failure */
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    const group = await start(broker);
    await (await broker.transport().producer()).send("orders.created", null);
    await settle();
    expect(calls[0][0]).toBeNull();
    await group.stop();
  });

  it("should deliver the whole batch to a batch handler", async () => {
    /** appended before the consumer joins, so one fetch returns both records */
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.archived", Buffer.from('"one"'));
    broker.append("orders.archived", Buffer.from('"two"'));
    const group = await start(broker);
    await settle();

    const [batch, context] = calls[0];
    expect(batch.topic).toBe("orders.archived");
    expect(batch.partition).toBe(0);
    expect(batch.messages.map((item: KafkaRecord) => item.value?.toString())).toEqual(['"one"', '"two"']);
    expect(typeof batch.commitOffsetsIfNecessary).toBe("function");
    /** the context describes the last record, which is the one the batch commits through */
    expect(context.offset).toBe("1");
    await group.stop();
  });

  it("should prefer an exact handler over a pattern", async () => {
    /** `orders.created` is declared next to `orders.*`, and the exact one owns it */
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    broker.createTopic("orders.updated");
    const group = await start(broker);
    const producer = await broker.transport().producer();
    await producer.send("orders.created", Buffer.from("{}"));
    await producer.send("orders.updated", Buffer.from("{}"));
    await settle();

    expect(calls.map(item => item[0] instanceof Object && !(item[0] instanceof Buffer) ? "exact" : item[0]))
      .toEqual(["exact", "pattern"]);
    await group.stop();
  });

  it("should dispatch a pattern to every matching topic", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.updated");
    broker.createTopic("orders.cancelled");
    const group = await start(broker);
    const producer = await broker.transport().producer();
    await producer.send("orders.updated", Buffer.from("{}"));
    await producer.send("orders.cancelled", Buffer.from("{}"));
    await settle();

    expect(calls.filter(item => item[0] === "pattern")).toHaveLength(2);
    await group.stop();
  });
});
