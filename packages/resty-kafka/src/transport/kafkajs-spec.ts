import {KafkaJsTransport} from "./kafkajs";

/**
 * The real-broker suite.
 *
 * Skipped unless `KAFKA_BROKERS` is set, so CI stays hermetic while a local run against a container
 * proves the wiring end to end:
 *
 * `docker run -p 9092:9092 apache/kafka:latest`
 * `KAFKA_BROKERS=localhost:9092 npm test`
 */
const brokers = process.env.KAFKA_BROKERS?.split(",").filter(item => item !== "");
const describeBroker = brokers === undefined ? describe.skip : describe;

describeBroker("KafkaJsTransport against a real broker", () => {
  const topic = `typeix-probe-${Date.now()}`;
  const groupId = `typeix-probe-${Date.now()}`;

  it("should publish and consume a record, and list the topic", async () => {
    const transport = new KafkaJsTransport({
      brokers: brokers as Array<string>,
      clientId: "typeix-resty-kafka-spec",
      producer: {idempotent: true}
    });
    const producer = await transport.producer();
    await producer.send(topic, Buffer.from('{"id":1}'), {key: Buffer.from("ada")});

    /** the broker has to know the topic before a consumer can subscribe to it */
    for (let attempt = 0; attempt < 50 && !(await transport.topics()).includes(topic); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    expect(await transport.topics()).toContain(topic);

    const consumer = await transport.consumer({groupId, fromBeginning: true});
    const received: Array<string> = [];
    let assigned: unknown;
    consumer.onAssign(assignment => {
      assigned = assignment;
    });
    await consumer.subscribe([topic]);
    await consumer.run({
      autoCommit: false,
      eachBatchAutoResolve: false,
      eachBatch: async batch => {
        received.push(...batch.messages.map(message => message.value?.toString("utf8") ?? ""));
        await batch.commitOffsetsIfNecessary?.();
      }
    });

    /** the fetch is not instant on a real broker, so poll instead of sleeping once */
    for (let attempt = 0; attempt < 50 && received.length === 0; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    expect(received).toEqual(['{"id":1}']);
    expect(assigned).toEqual({[topic]: [0]});
    await consumer.disconnect();
    await transport.disconnect();
  }, 30_000);
});
