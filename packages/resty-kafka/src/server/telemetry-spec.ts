import {createModuleInjector, RootModule, TELEMETRY} from "@typeix/resty";
import {KafkaConfiguration} from "../decorators/configuration";
import {KafkaController} from "../decorators/controller";
import {Topic} from "../decorators/handlers";
import {getKafkaDefinitions} from "../helpers/discovery";
import {MemoryBroker} from "../transport/memory";
import {KafkaGroup} from "./group";

function settle(ms = 10): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function collector(): {spans: Array<any>; telemetry: any} {
  const spans: Array<any> = [];
  let counter = 0;
  return {
    spans,
    telemetry: {
      startSpan(name: string, options: any): any {
        const id = ++counter;
        const span: any = {
          id,
          name,
          options,
          attributes: {...(options?.attributes ?? {})},
          status: undefined,
          ended: false,
          context(): {value: {spanId: string}} {
            return {value: {spanId: `span-${id}`}};
          },
          setAttribute(key: string, value: any): void {
            span.attributes[key] = value;
          },
          recordException(): void {
            /** noop */
          },
          setStatus(status: any): void {
            span.status = status;
          },
          end(): void {
            span.ended = true;
          }
        };
        spans.push(span);
        return span;
      }
    }
  };
}

describe("kafka telemetry", () => {

  it("should create a process span for each record", async () => {
    const fake = collector();

    @KafkaController({groupId: "traced", fromBeginning: true})
    class TracedKafkaController {
      @Topic("traced.events")
      async handle(): Promise<void> {
        /** noop */
      }
    }

    @KafkaConfiguration({brokers: ["localhost:9092"]})
    @RootModule({
      shared_providers: [{provide: TELEMETRY, useValue: fake.telemetry}],
      controllers: [TracedKafkaController]
    })
    class Application {
    }

    const broker = new MemoryBroker({partitions: 1});
    broker.createTopic("traced.events");
    const {moduleInjector} = await createModuleInjector(Application);
    const definitions = getKafkaDefinitions(moduleInjector);
    const transport = broker.transport();
    const group = new KafkaGroup("traced", definitions, {
      moduleInjector,
      transport,
      config: {deserializer: "json"}
    });
    await group.start(await transport.topics());
    const producer = await transport.producer();
    await producer.send("traced.events", Buffer.from('{"id":1}'));
    await settle(30);
    await group.stop();

    const span = fake.spans.find(item => item.name === "kafka.process traced.events");
    expect(span).toBeDefined();
    expect(span.attributes["messaging.system"]).toBe("kafka");
    expect(span.attributes["messaging.destination.name"]).toBe("traced.events");
    expect(span.attributes["messaging.kafka.consumer.group"]).toBe("traced");
    expect(span.attributes["messaging.kafka.partition"]).toBe(0);
    expect(span.attributes["messaging.kafka.offset"]).toBe("0");
    expect(span.attributes["messaging.batch.message_count"]).toBe(1);
    expect(span.attributes["typeix.kafka.controller"]).toBe("TracedKafkaController");
    expect(span.ended).toBe(true);
  });
});
