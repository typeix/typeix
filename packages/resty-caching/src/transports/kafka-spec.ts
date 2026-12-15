import {RootModule} from "@typeix/resty";
import {
  KafkaBody, KafkaConfiguration, KafkaController, MemoryBroker, Topic, pipeKafka
} from "@typeix/resty-kafka";
import {Cached, CachingConfiguration} from "../index";
import {CacheHub} from "../hub";

/**
 * Caching a Kafka handler.
 *
 * A Kafka handler is reached through the same DI method interception as a service or a controller, so
 * this proves the decorators survive a third transport. `@typeix/resty-kafka` is a devDependency only,
 * and the `MemoryBroker` stands in for a real cluster.
 *
 * Two things this spec is careful about, both learned by getting them wrong first:
 *
 * - the handler **returns** a value. A `Promise<void>` handler yields `undefined`, which the hub
 *   refuses to cache because the DI executor would run the method again - so a void handler is never
 *   cached, on any transport.
 * - the key is the record **id**, from `@KafkaBody()`. `@KafkaBatch()` resolves to `scope.batch`,
 *   which the memory broker leaves unset for a dispatch that is not fetched in batch mode, so a key
 *   built from it would throw rather than cache.
 */
describe("caching a kafka handler", () => {

  let handled = 0;

  @KafkaController({groupId: "caching", fromBeginning: true})
  class OrdersController {

    @Topic("orders.created")
    @Cached("order", {key: ([body]) => body.id})
    async created(@KafkaBody() body: {id: number; total: number}): Promise<{id: number; total: number}> {
      handled++;
      return body;
    }
  }

  /** resolve after the pending microtasks, so a delivery had a chance to happen */
  const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 30));

  /**
   * A fresh group and module per test, because `fromBeginning` replays from the committed offset and
   * `pipeKafka` publishes `KafkaProducer` on the shared injector, so piping one class twice collides.
   *
   * @param sends the records to publish, in order
   */
  const run = async (sends: Array<{id: number; total: number}>): Promise<CacheHub> => {
    handled = 0;

    @CachingConfiguration({
      stores: {primary: {type: "memory"}},
      policies: {order: {store: "primary", ttl: 60}}
    })
    @KafkaConfiguration({brokers: ["localhost:9092"]})
    @RootModule({shared_providers: [], controllers: [OrdersController]})
    class Run {
    }

    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("orders.created");
    const kafka = await pipeKafka(Run, {transport: broker.transport()});
    const hub: CacheHub = kafka.moduleInjector.getSharedInjector()!.get(CacheHub);
    try {
      for (const record of sends) {
        await kafka.producer.send("orders.created", record, {key: String(record.id)});
        await settle();
      }
    } finally {
      await kafka.stop();
    }
    return hub;
  };

  it("should serve a repeated record from the cache", async () => {
    const hub = await run([{id: 1, total: 10}, {id: 1, total: 10}]);

    /**
     * The same record arriving twice runs the handler once: the second delivery is served from the
     * cache, so the framework does not reprocess a payload it has already handled under this key.
     */
    expect(handled).toBe(1);
    expect(hub.stats().hits).toBe(1);
  });

  it("should run the handler for a different record", async () => {
    await run([{id: 1, total: 10}, {id: 2, total: 20}]);

    /** the key is the record id, so a different id is a different entry */
    expect(handled).toBe(2);
  });
});
