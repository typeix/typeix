import {createModuleInjector, RootModule} from "@typeix/resty";
import {KafkaController} from "../decorators/controller";
import {Topic} from "../decorators/handlers";
import {KafkaBody} from "../decorators/params";
import {KafkaConfig} from "../decorators/configuration";
import {KafkaDefinition, getKafkaDefinitions} from "../helpers/discovery";
import {MemoryBroker} from "../transport/memory";
import {KafkaGroup} from "./group";

/** resolve after the pending microtasks, so a delivery had a chance to happen */
function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 5));
}

/** every construction, so a test can count instances rather than guess */
const constructed: Array<string> = [];
/** every body a handler received */
const received: Array<string> = [];
/** what each instance held when it was revoked */
const revoked: Array<string> = [];

@KafkaController({groupId: "workers", fromBeginning: true})
class CountingController {
  private seen: Array<string> = [];

  constructor() {
    constructed.push("CountingController");
  }

  @Topic("orders.created")
  async handle(@KafkaBody() body: unknown): Promise<void> {
    this.seen.push(String(body));
    received.push(String(body));
  }

  async afterRevoke(): Promise<void> {
    revoked.push(this.seen.join(","));
  }
}

@KafkaController({groupId: "workers", fromBeginning: true})
class PaidController {
  constructor() {
    constructed.push("PaidController");
  }

  @Topic("orders.paid")
  async handle(@KafkaBody() body: unknown): Promise<void> {
    received.push(`paid:${String(body)}`);
  }
}

@KafkaController({groupId: "paid", fromBeginning: true})
class PaidOnlyController {
  @Topic("orders.paid")
  async handle(@KafkaBody() body: unknown): Promise<void> {
    received.push(`paid-only:${String(body)}`);
  }
}

@KafkaController({groupId: "singletons", fromBeginning: true, scope: "singleton"})
class SingletonController {
  constructor() {
    constructed.push("SingletonController");
  }

  @Topic("events.created")
  async handle(@KafkaBody() body: unknown): Promise<void> {
    received.push(`singleton:${String(body)}`);
  }
}

@KafkaController({groupId: "per-message", fromBeginning: true, scope: "message"})
class MessageScopedController {
  constructor() {
    constructed.push("MessageScopedController");
  }

  @Topic("events.created")
  async handle(@KafkaBody() body: unknown): Promise<void> {
    received.push(`message:${String(body)}`);
  }
}

@KafkaController({groupId: "partitioned", fromBeginning: true})
class PartitionedController {
  /** the construction index is the identity a test can compare */
  private readonly id = constructed.length;

  constructor() {
    constructed.push("PartitionedController");
  }

  @Topic("events.created")
  async handle(@KafkaBody() body: unknown): Promise<void> {
    received.push(`partitioned:${this.id}:${String(body)}`);
  }
}

/**
 * Build a group over the in-memory broker, the way `pipeKafka` will.
 * @param controllers the controllers of the group
 * @param broker the broker
 * @param options group name and configuration
 */
async function groupOf(
  controllers: Array<Function>,
  broker: MemoryBroker,
  options: {groupId: string; config?: Partial<KafkaConfig>}
): Promise<{group: KafkaGroup; definitions: Array<KafkaDefinition>; transport: any}> {
  @RootModule({shared_providers: [], controllers})
  class Application {
  }
  const {moduleInjector} = await createModuleInjector(Application);
  const definitions = getKafkaDefinitions(moduleInjector)
    .filter(definition => definition.groupId === options.groupId);
  const transport = broker.transport();
  const group = new KafkaGroup(options.groupId, definitions, {
    moduleInjector,
    transport,
    /** the specs send plain strings, so the body is the raw buffer and `String` is the payload */
    config: {deserializer: "buffer", ...(options.config ?? {})}
  });
  return {group, definitions, transport};
}

beforeEach(() => {
  constructed.length = 0;
  received.length = 0;
  revoked.length = 0;
});

describe("KafkaGroup lifecycle", () => {

  it("should build one instance per partition and destroy it on revoke", async () => {
    /** two partitions, one member: two workers; a second member takes one away */
    const broker = new MemoryBroker({partitions: 2});
    broker.createTopic("orders.created");
    const transport = broker.transport();
    const {group} = await groupOf([CountingController], broker, {groupId: "workers"});
    await group.start(await transport.topics());
    expect(constructed).toHaveLength(2);

    /** the second member joins the same group, so the first revokes half its assignment */
    const other = await transport.consumer({groupId: "workers", fromBeginning: true});
    await other.subscribe(["orders.created"]);
    await other.run({autoCommit: false, eachBatchAutoResolve: false, eachBatch: async () => undefined});
    await settle();

    expect(revoked).toHaveLength(1);
    expect(group.ownedPartitions()).toEqual({"orders.created": [0]});
    await group.stop();
    await other.disconnect();
  });

  it("should build a fresh instance when a partition comes back", async () => {
    /** state must not follow a partition that changed hands and returned */
    const broker = new MemoryBroker({partitions: 2});
    broker.createTopic("orders.created");
    const transport = broker.transport();
    const {group} = await groupOf([CountingController], broker, {groupId: "workers"});
    await group.start(await transport.topics());
    const other = await transport.consumer({groupId: "workers", fromBeginning: true});
    await other.subscribe(["orders.created"]);
    await other.run({autoCommit: false, eachBatchAutoResolve: false, eachBatch: async () => undefined});
    await settle();
    await other.disconnect();
    await settle();

    /** two workers, one revoked, one rebuilt: the rebuilt one is a different object */
    expect(constructed).toHaveLength(3);
    expect(group.ownedPartitions()).toEqual({"orders.created": [0, 1]});
    await group.stop();
  });

  it("should subscribe one consumer to the topics of several controllers", async () => {
    /** a group is a subscription, not a controller: both topics come from one member */
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    broker.createTopic("orders.paid");
    const transport = broker.transport();
    const {group} = await groupOf([CountingController, PaidController], broker, {groupId: "workers"});
    await group.start(await transport.topics());

    const producer = await transport.producer();
    await producer.send("orders.created", Buffer.from("created"));
    await producer.send("orders.paid", Buffer.from("paid"));
    await settle();

    expect(received).toEqual(["created", "paid:paid"]);
    await group.stop();
  });

  it("should not dispatch a topic of another group", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    broker.createTopic("orders.paid");
    const transport = broker.transport();
    const workers = await groupOf([CountingController], broker, {groupId: "workers"});
    const paid = await groupOf([PaidOnlyController], broker, {groupId: "paid"});
    await workers.group.start(await transport.topics());
    await paid.group.start(await transport.topics());

    const producer = await transport.producer();
    await producer.send("orders.paid", Buffer.from("only-paid"));
    await settle();

    expect(received).toEqual(["paid-only:only-paid"]);
    await workers.group.stop();
    await paid.group.stop();
  });

  it("should destroy every worker on stop", async () => {
    const broker = new MemoryBroker({partitions: 2});
    broker.createTopic("orders.created");
    const transport = broker.transport();
    const {group} = await groupOf([CountingController], broker, {groupId: "workers"});
    await group.start(await transport.topics());
    await group.stop();
    /** stop is a revoke of everything, so both workers report their state */
    expect(revoked).toHaveLength(2);
  });

  it("should not dispatch a record that arrives after stop", async () => {
    /** a batch delivered while shutting down must not reach a destroyed controller */
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    const transport = broker.transport();
    const {group} = await groupOf([CountingController], broker, {groupId: "workers"});
    await group.start(await transport.topics());
    await group.stop();
    const producer = await transport.producer();
    await producer.send("orders.created", Buffer.from("too-late"));
    await settle();
    /** the worker reported its empty state on revoke and received nothing */
    expect(received).toEqual([]);
    expect(revoked).toEqual([""]);
  });
});

describe("KafkaGroup scope", () => {

  it("should build one instance for a singleton across partitions", async () => {
    const broker = new MemoryBroker({partitions: 2});
    broker.createTopic("events.created");
    const transport = broker.transport();
    const {group} = await groupOf([SingletonController], broker, {groupId: "singletons"});
    await group.start(await transport.topics());

    const producer = await transport.producer();
    await producer.send("events.created", Buffer.from("one"), {partition: 0});
    await producer.send("events.created", Buffer.from("two"), {partition: 1});
    await settle();

    expect(constructed).toEqual(["SingletonController"]);
    expect(received).toEqual(["singleton:one", "singleton:two"]);
    await group.stop();
  });

  it("should build an instance per record for the message scope", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("events.created");
    const transport = broker.transport();
    const {group} = await groupOf([MessageScopedController], broker, {groupId: "per-message"});
    await group.start(await transport.topics());

    const producer = await transport.producer();
    for (const value of ["one", "two", "three"]) {
      await producer.send("events.created", Buffer.from(value));
    }
    await settle();

    expect(constructed).toHaveLength(3);
    expect(received).toEqual(["message:one", "message:two", "message:three"]);
    await group.stop();
  });

  it("should build one instance per partition for the default scope", async () => {
    const broker = new MemoryBroker({partitions: 2});
    broker.createTopic("events.created");
    const transport = broker.transport();
    const {group} = await groupOf([PartitionedController], broker, {groupId: "partitioned"});
    await group.start(await transport.topics());
    expect(constructed).toHaveLength(2);

    const producer = await transport.producer();
    await producer.send("events.created", Buffer.from("one"), {partition: 0});
    await producer.send("events.created", Buffer.from("two"), {partition: 1});
    await settle();

    /** two different instance ids, one per partition */
    const ids = received.map(item => item.split(":")[1]);
    expect(new Set(ids).size).toBe(2);
    await group.stop();
  });
});
