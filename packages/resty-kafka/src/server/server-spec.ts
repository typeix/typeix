import {RootModule} from "@typeix/resty";
import {KafkaConfig, KafkaConfiguration} from "../decorators/configuration";
import {KafkaController} from "../decorators/controller";
import {Topic} from "../decorators/handlers";
import {KafkaBatch, KafkaBody} from "../decorators/params";
import {MemoryBroker} from "../transport/memory";
import {KafkaProducer} from "./producer";
import {pipeKafka} from "./server";

/** resolve after the pending microtasks, so a delivery had a chance to happen */
function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 5));
}

/** what the terminal controller received */
const archived: Array<number> = [];

@KafkaController({groupId: "pipe", fromBeginning: true})
class OrdersController {
  constructor(private readonly kafka: KafkaProducer) {
  }

  @Topic("orders.created")
  async created(@KafkaBody() body: {id: number}): Promise<void> {
    await this.kafka.send("orders.archived", {id: body.id}, {key: String(body.id)});
  }
}

@KafkaController({groupId: "pipe", fromBeginning: true})
class ArchiveController {
  @Topic("orders.archived")
  async archived(@KafkaBody() body: {id: number}): Promise<void> {
    archived.push(body.id);
  }
}

@KafkaController({groupId: "typo", fromBeginning: true})
class TypoController {
  @Topic("order.*")
  async handle(@KafkaBody() body: unknown): Promise<void> {
    void body;
  }
}

@KafkaController({groupId: "shape", fromBeginning: true})
class ShapeController {
  @Topic("orders.created", {batch: true})
  async handle(@KafkaBody() body: unknown): Promise<void> {
    void body;
  }
}

/**
 * A root module over the given controllers.
 * @param controllers the controllers
 * @param config optional declared configuration
 */
function appOf(controllers: Array<Function>, config?: KafkaConfig): Function {
  class Application {
  }
  if (config !== undefined) {
    KafkaConfiguration(config)(Application);
  }
  RootModule({shared_providers: [], controllers})(Application);
  return Application;
}

beforeEach(() => {
  archived.length = 0;
});

describe("pipeKafka", () => {

  it("should refuse an application without a controller", async () => {
    /** a worker that consumes nothing exits successfully, which looks like health */
    await expect(pipeKafka(appOf([], {brokers: ["localhost:9092"]}), {transport: new MemoryBroker().transport()}))
      .rejects.toThrow(/no controller found/);
  });

  it("should refuse a missing brokers list", async () => {
    await expect(pipeKafka(appOf([OrdersController]))).rejects.toThrow(/brokers is required/);
  });

  it("should consume and let a handler publish through the injected producer", async () => {
    const broker = new MemoryBroker({partitions: 2});
    broker.createTopic("orders.created");
    broker.createTopic("orders.archived");
    const kafka = await pipeKafka(appOf([OrdersController, ArchiveController]), {transport: broker.transport()});

    await kafka.producer.send("orders.created", {id: 7}, {key: "7"});
    await settle();

    expect(archived).toEqual([7]);
    await kafka.stop();
  });

  it("should merge the controllers of one group into one consumer", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    broker.createTopic("orders.archived");
    const kafka = await pipeKafka(appOf([OrdersController, ArchiveController]), {transport: broker.transport()});
    expect(kafka.groups).toHaveLength(1);
    expect(kafka.groups[0].groupId).toBe("pipe");
    await kafka.stop();
  });

  it("should not consume before start when autoStart is off", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    broker.createTopic("orders.archived");
    const kafka = await pipeKafka(appOf([OrdersController, ArchiveController]), {
      transport: broker.transport(),
      autoStart: false
    });
    await kafka.producer.send("orders.created", {id: 1}, {key: "1"});
    await settle();
    expect(archived).toEqual([]);

    await kafka.start();
    await kafka.producer.send("orders.created", {id: 2}, {key: "2"});
    await settle();
    /** the record that arrived while stopped is replayed, which is what `fromBeginning` promises */
    expect(archived).toEqual([1, 2]);
    await kafka.stop();
  });

  it("should report health up while running and down after stop", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    broker.createTopic("orders.archived");
    const kafka = await pipeKafka(appOf([OrdersController, ArchiveController]), {transport: broker.transport()});
    expect(kafka.health().status).toBe("up");

    await kafka.stop();
    expect(kafka.health().status).toBe("down");
    /** a second stop is a no-op, which is what a signal handler needs */
    await expect(kafka.stop()).resolves.toBeUndefined();
  });

  it("should fail the boot for a pattern that matches nothing", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    await expect(pipeKafka(appOf([TypoController]), {transport: broker.transport()}))
      .rejects.toThrow(/no topic starts with "order"/);
  });

  it("should fail the boot for a body parameter on a batch topic", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    await expect(pipeKafka(appOf([ShapeController]), {transport: broker.transport()}))
      .rejects.toThrow(/@KafkaBody\(\) handle on ShapeController: the topic is declared \{batch: true\}/);
  });
});

describe("pipeKafka configuration", () => {

  it("should prefer the pipe options over the declared configuration", async () => {
    /** the declared list is a placeholder, the pipe points at the broker that exists */
    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    broker.createTopic("orders.archived");
    const Application = appOf([OrdersController, ArchiveController], {
      brokers: ["not-a-broker:9092"],
      commit: "manual"
    });
    /** `commit: "manual"` declared, overridden to the default so the offsets still move */
    const kafka = await pipeKafka(Application, {transport: broker.transport(), commit: "after-success"});
    await kafka.producer.send("orders.created", {id: 3}, {key: "3"});
    await settle();
    expect(archived).toEqual([3]);
    await kafka.stop();
  });
});

describe("a batch controller through the pipe", () => {

  it("should receive a whole batch", async () => {
    /** declared before the pipe runs, so the first fetch returns both */
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from('{"id":1}'));
    broker.append("orders.created", Buffer.from('{"id":2}'));

    @KafkaController({groupId: "batched", fromBeginning: true})
    class BatchController {
      @Topic("orders.created", {batch: true})
      async handle(@KafkaBatch() batch: any): Promise<void> {
        archived.push(batch.messages.length);
      }
    }
    const kafka = await pipeKafka(appOf([BatchController]), {transport: broker.transport()});
    await settle();

    expect(archived).toEqual([2]);
    await kafka.stop();
  });
});
