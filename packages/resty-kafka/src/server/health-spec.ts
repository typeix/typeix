import {createModuleInjector, RootModule} from "@typeix/resty";
import {KafkaController} from "../decorators/controller";
import {Topic} from "../decorators/handlers";
import {KafkaBody} from "../decorators/params";
import {getKafkaDefinitions} from "../helpers/discovery";
import {MemoryBroker} from "../transport/memory";
import {KafkaConsumerSeam, KafkaTransport} from "../transport/types";
import {KafkaHealth} from "./health";
import {KafkaGroup} from "./group";

/** resolve after the pending microtasks, so a delivery had a chance to happen */
function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 5));
}

const handled: Array<string> = [];

@KafkaController({groupId: "metrics", fromBeginning: true})
class MetricsController {
  @Topic("orders.created")
  async handle(@KafkaBody() body: unknown): Promise<void> {
    handled.push(String(body));
  }
}

/**
 * A transport that reports a high watermark higher than the fetched records.
 *
 * The in-memory broker always returns everything it has, so its lag is zero by construction. A real
 * broker fetches a window, which is why the arithmetic is proven here with an inflated watermark.
 *
 * @param transport the real transport
 * @param high the watermark to report
 */
function withHighWatermark(transport: KafkaTransport, high: string): KafkaTransport {
  return {
    producer: () => transport.producer(),
    topics: () => transport.topics(),
    disconnect: () => transport.disconnect(),
    consumer: async (config): Promise<KafkaConsumerSeam> => {
      const inner = await transport.consumer(config);
      return {
        subscribe: topics => inner.subscribe(topics),
        pause: partitions => inner.pause(partitions),
        seek: offsets => inner.seek(offsets),
        disconnect: () => inner.disconnect(),
        onAssign: listener => inner.onAssign(listener),
        onRevoke: listener => inner.onRevoke(listener),
        onCrash: listener => inner.onCrash(listener),
        commitOffsets: offsets => inner.commitOffsets(offsets),
        run: options => inner.run({
          ...options,
          eachBatch: async batch => options.eachBatch({...batch, highWatermark: high})
        })
      };
    }
  };
}

/**
 * Start a group over the broker.
 * @param broker the broker
 * @param transport the transport to use
 */
async function start(broker: MemoryBroker, transport?: KafkaTransport): Promise<KafkaGroup> {
  @RootModule({shared_providers: [], controllers: [MetricsController]})
  class Application {
  }
  const {moduleInjector} = await createModuleInjector(Application);
  const definitions = getKafkaDefinitions(moduleInjector).filter(item => item.groupId === "metrics");
  const group = new KafkaGroup("metrics", definitions, {
    moduleInjector,
    transport: transport ?? broker.transport(),
    config: {deserializer: "buffer"}
  });
  await group.start(await (transport ?? broker.transport()).topics());
  return group;
}

beforeEach(() => {
  handled.length = 0;
});

describe("KafkaGroup health", () => {

  it("should report a group that has not started as down", () => {
    const group = new KafkaGroup("metrics", [], {moduleInjector: {}, transport: undefined as any, config: {}});
    expect(group.health()).toEqual({groupId: "metrics", topics: [], running: false, partitions: []});
  });

  it("should report the owned partitions and zero lag once caught up", async () => {
    const broker = new MemoryBroker({partitions: 2});
    broker.append("orders.created", Buffer.from("one"), {partition: 0});
    const group = await start(broker);
    await settle();

    const health = group.health();
    expect(health.running).toBe(true);
    expect(health.topics).toEqual(["orders.created"]);
    expect(health.partitions).toEqual([
      {topic: "orders.created", partition: 0, highWatermark: "0", handledOffset: "0", lag: 0},
      {topic: "orders.created", partition: 1, highWatermark: null, handledOffset: null, lag: 0}
    ]);
    await group.stop();
  });

  it("should report the records fetched but not dispatched as lag", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"));
    broker.append("orders.created", Buffer.from("two"));
    const group = await start(broker, withHighWatermark(broker.transport(), "9"));
    await settle();

    const [partition] = group.health().partitions;
    expect(partition.handledOffset).toBe("1");
    expect(partition.highWatermark).toBe("9");
    expect(partition.lag).toBe(8);
    await group.stop();
  });

  it("should stop reporting a partition once it is revoked", async () => {
    const broker = new MemoryBroker({partitions: 2});
    broker.createTopic("orders.created");
    const transport = broker.transport();
    const group = await start(broker, transport);
    expect(group.health().partitions).toHaveLength(2);

    const other = await transport.consumer({groupId: "metrics", fromBeginning: true});
    await other.subscribe(["orders.created"]);
    await other.run({autoCommit: false, eachBatchAutoResolve: false, eachBatch: async () => undefined});
    await settle();

    expect(group.health().partitions.map(item => item.partition)).toEqual([0]);
    await group.stop();
    await other.disconnect();
  });
});

describe("KafkaHealth", () => {

  it("should report down when there is no group", () => {
    expect(new KafkaHealth().snapshot().status).toBe("down");
  });

  it("should report up when every group is running", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    const group = await start(broker);
    const health = new KafkaHealth([group]);
    const snapshot = health.snapshot();

    expect(snapshot.status).toBe("up");
    expect(snapshot.groups.map(item => item.groupId)).toEqual(["metrics"]);
    expect(snapshot.checkedAt).toMatch(/^\d+$/);
    expect(health.ready().ready).toBe(true);
    await group.stop();
  });

  it("should report down after the group stopped", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    const group = await start(broker);
    await group.stop();
    const snapshot = new KafkaHealth([group]).snapshot();
    expect(snapshot.status).toBe("down");
    expect(snapshot.groups[0].running).toBe(false);
  });
});
