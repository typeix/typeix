import {Injectable} from "@typeix/di";
import {Inject, RootModule} from "@typeix/resty";
import {
  KafkaBody,
  KafkaController,
  KafkaFailure,
  KafkaMessage,
  MemoryBroker,
  OnKafkaError,
  Topic,
  pipeKafka
} from "@typeix/resty-kafka";
import {settle, waitFor} from "../helpers/http";

let messageInstances = 0;
let partitionInstances = 0;
let singletonInstances = 0;
const messageRecords: Array<{body: any; instanceId: number; stateBody: any}> = [];
const partitionRecords: Array<{body: any; instanceId: number}> = [];
const singletonRecords: Array<{body: any; instanceId: number}> = [];
const failureErrors: Array<any> = [];
const processedAfterFailures: Array<any> = [];

@Injectable()
class MessageState {
  body: any;
}

@KafkaController({groupId: "iso-message", fromBeginning: true, scope: "message", providers: [MessageState]})
class MessageScopedController {
  @Inject() state: MessageState;
  readonly instanceId = ++messageInstances;

  @Topic("iso.messages")
  async handle(@KafkaBody() body: any): Promise<void> {
    this.state.body = body;
    messageRecords.push({body, instanceId: this.instanceId, stateBody: this.state.body});
  }
}

@KafkaController({groupId: "iso-partition", fromBeginning: true, providers: [MessageState]})
class PartitionScopedController {
  @Inject() state: MessageState;
  readonly instanceId = ++partitionInstances;

  @Topic("iso.partitions")
  async handle(@KafkaBody() body: any): Promise<void> {
    this.state.body = body;
    partitionRecords.push({body, instanceId: this.instanceId});
  }
}

@KafkaController({groupId: "iso-singleton", fromBeginning: true, scope: "singleton"})
class SingletonKafkaController {
  readonly instanceId = ++singletonInstances;

  @Topic("iso.singleton")
  async handle(@KafkaBody() body: any): Promise<void> {
    singletonRecords.push({body, instanceId: this.instanceId});
  }
}

@KafkaController({groupId: "iso-failure", fromBeginning: true, scope: "message"})
class FailingKafkaController {
  @Topic("iso.failures")
  async handle(@KafkaBody() body: any): Promise<void> {
    if (body.kind !== "boom") {
      processedAfterFailures.push(body.kind);
      return;
    }
    throw new Error("handler failed");
  }

  @OnKafkaError()
  async onError(@KafkaFailure() error: Error, @KafkaMessage() record: any): Promise<void> {
    failureErrors.push({message: error.message, body: String(record.value)});
  }
}

function appOf(controllers: Array<Function>) {
  @RootModule({shared_providers: [], controllers})
  class Application {
  }
  return Application;
}

describe("Kafka transport isolation", () => {

  beforeEach(() => {
    messageInstances = 0;
    partitionInstances = 0;
    singletonInstances = 0;
    messageRecords.length = 0;
    partitionRecords.length = 0;
    singletonRecords.length = 0;
    failureErrors.length = 0;
    processedAfterFailures.length = 0;
  });

  it("should create a fresh controller and state per message with scope message", async () => {
    const broker = new MemoryBroker({partitions: 1});
    const kafka = await pipeKafka(appOf([MessageScopedController]), {
      transport: broker.transport(),
      deserializer: "json"
    });
    try {
      for (const id of [1, 2, 3, 4, 5]) {
        await kafka.producer.send("iso.messages", {id});
      }
      await waitFor(() => messageRecords.length === 5);
      expect(messageInstances).toBe(5);
      expect(new Set(messageRecords.map(record => record.instanceId)).size).toBe(5);
      for (const record of messageRecords) {
        expect(record.stateBody).toEqual(record.body);
      }
    } finally {
      await kafka.stop();
    }
  });

  it("should keep one controller per partition assignment and share it within the partition", async () => {
    const broker = new MemoryBroker({partitions: 2});
    const kafka = await pipeKafka(appOf([PartitionScopedController]), {
      transport: broker.transport(),
      deserializer: "json"
    });
    try {
      await kafka.producer.send("iso.partitions", {id: "p0-a"}, {partition: 0});
      await kafka.producer.send("iso.partitions", {id: "p0-b"}, {partition: 0});
      await kafka.producer.send("iso.partitions", {id: "p1-a"}, {partition: 1});
      await kafka.producer.send("iso.partitions", {id: "p1-b"}, {partition: 1});
      await waitFor(() => partitionRecords.length === 4);
      expect(partitionInstances).toBe(2);
      const byBody = new Map(partitionRecords.map(record => [record.body.id, record.instanceId]));
      expect(byBody.get("p0-a")).toBe(byBody.get("p0-b"));
      expect(byBody.get("p1-a")).toBe(byBody.get("p1-b"));
      expect(byBody.get("p0-a")).not.toBe(byBody.get("p1-a"));
    } finally {
      await kafka.stop();
    }
  });

  it("should share one controller across all messages with scope singleton", async () => {
    const broker = new MemoryBroker({partitions: 1});
    const kafka = await pipeKafka(appOf([SingletonKafkaController]), {
      transport: broker.transport(),
      deserializer: "json"
    });
    try {
      for (const id of ["a", "b", "c"]) {
        await kafka.producer.send("iso.singleton", {id});
      }
      await waitFor(() => singletonRecords.length === 3);
      expect(singletonInstances).toBe(1);
      expect(new Set(singletonRecords.map(record => record.instanceId)).size).toBe(1);
    } finally {
      await kafka.stop();
    }
  });

  it("should keep consuming after a failed message and report it to OnKafkaError", async () => {
    const broker = new MemoryBroker({partitions: 1});
    const kafka = await pipeKafka(appOf([FailingKafkaController]), {
      transport: broker.transport(),
      deserializer: "json",
      retry: {attempts: 0},
      deadLetter: true
    });
    try {
      await kafka.producer.send("iso.failures", {kind: "boom"});
      await kafka.producer.send("iso.failures", {kind: "second"});
      await kafka.producer.send("iso.failures", {kind: "third"});
      await waitFor(() => processedAfterFailures.length === 2 && failureErrors.length === 1);
      expect(processedAfterFailures).toEqual(["second", "third"]);
      expect(failureErrors[0].message).toContain("handler failed");
      expect(broker.records("iso.failures.dlt").length).toBe(1);
    } finally {
      await settle(10);
      await kafka.stop();
    }
  });
});
