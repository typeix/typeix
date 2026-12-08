import {MemoryBroker} from "../transport/memory";
import {KafkaError} from "../transport/types";
import {KafkaProducer} from "./producer";

/** a producer wired to a fresh in-memory broker */
async function producerOf(broker: MemoryBroker): Promise<KafkaProducer> {
  return new KafkaProducer().attach(await broker.transport().producer());
}

describe("KafkaProducer", () => {

  it("should refuse to send before a transport is attached", async () => {
    /** an unattached producer is a pipe that never ran, not a broker problem, so it is not retryable */
    const producer = new KafkaProducer();
    try {
      await producer.send("orders.created", {id: 1});
      throw new Error("expected the send to be refused");
    } catch (error) {
      expect(error).toBeInstanceOf(KafkaError);
      expect((error as KafkaError).retryable).toBe(false);
      expect((error as KafkaError).message).toContain("pipeKafka never ran");
    }
  });

  it("should encode an object as json", async () => {
    const broker = new MemoryBroker();
    await (await producerOf(broker)).send("orders.created", {id: 7, total: 2});
    expect(JSON.parse(broker.records("orders.created")[0].value as string)).toEqual({id: 7, total: 2});
  });

  it("should send a string as it is", async () => {
    /** JSON encoding a string would wrap it in quotes and change the payload */
    const broker = new MemoryBroker();
    await (await producerOf(broker)).send("orders.created", "plain");
    expect(broker.records("orders.created")[0].value).toBe("plain");
  });

  it("should send a buffer unchanged", async () => {
    const broker = new MemoryBroker();
    await (await producerOf(broker)).send("orders.created", Buffer.from([1, 2, 3]));
    expect(broker.records("orders.created")[0].value).toBe(Buffer.from([1, 2, 3]).toString("utf8"));
  });

  it("should send a tombstone for a null body", async () => {
    /** under log compaction a null value is a delete; encoding it would store the word "null" */
    const broker = new MemoryBroker();
    await (await producerOf(broker)).send("orders.compacted", null, {key: "ada"});
    expect(broker.records("orders.compacted")[0].value).toBeNull();
  });

  it("should keep records of one key on one partition", async () => {
    const broker = new MemoryBroker({partitions: 4});
    const producer = await producerOf(broker);
    for (const id of ["ada", "ada", "ada"]) {
      await producer.send("orders", {id}, {key: id});
    }
    expect(new Set(broker.records("orders").map(item => item.partition)).size).toBe(1);
  });

  it("should forward headers", async () => {
    const broker = new MemoryBroker();
    await (await producerOf(broker)).send("orders", {id: 1}, {key: "ada", headers: {"x-trace-id": "abc"}});
    const [record] = broker.read("orders", 0, BigInt("0"));
    expect(record.headers).toEqual({"x-trace-id": "abc"});
  });

  it("should honour an explicit partition", async () => {
    const broker = new MemoryBroker({partitions: 3});
    await (await producerOf(broker)).send("orders", {id: 1}, {key: "ada", partition: 2});
    expect(broker.records("orders")[0].partition).toBe(2);
  });

  it("should accept a buffer key", async () => {
    const broker = new MemoryBroker({partitions: 2});
    const producer = await producerOf(broker);
    await producer.send("orders", {id: 1}, {key: Buffer.from("ada")});
    await producer.send("orders", {id: 2}, {key: "ada"});
    expect(broker.records("orders")[0].partition).toBe(broker.records("orders")[1].partition);
  });

  it("should refuse a missing body instead of tombstoning the key", async () => {
    /** under compaction a null value deletes the key, so an omitted argument must not encode as one */
    const broker = new MemoryBroker();
    const producer = await producerOf(broker);
    await expect(producer.send("orders.compacted", undefined, {key: "ada"})).rejects.toThrow(/a body is required/);
    expect(broker.records("orders.compacted")).toEqual([]);
  });

  it("should forget the seam when disconnected", async () => {
    const broker = new MemoryBroker();
    const producer = await producerOf(broker);
    await producer.disconnect();
    await expect(producer.send("orders", {id: 1})).rejects.toBeInstanceOf(KafkaError);
  });
});
