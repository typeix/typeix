import {RootModule, TELEMETRY} from "@typeix/resty";
import {BullMQController} from "../decorators/controller";
import {Job} from "../decorators/handlers";
import {MemoryQueueTransport} from "../transport/memory";
import {pipeBullMQ} from "./server";

function settle(ms = 30): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

describe("bullmq telemetry", () => {

  it("should create a process span for each job", async () => {
    const spans: Array<any> = [];
    const telemetry = {
      startSpan(name: string, options: any): any {
        const span: any = {
          name,
          options,
          attributes: {...(options?.attributes ?? {})},
          status: undefined,
          ended: false,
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
    };

    @BullMQController({queue: "traced"})
    class TracedController {
      @Job("work")
      async work(): Promise<string> {
        return "done";
      }
    }

    @RootModule({
      shared_providers: [{provide: TELEMETRY, useValue: telemetry}],
      controllers: [TracedController]
    })
    class Application {
    }

    const queue = await pipeBullMQ(Application, {transport: new MemoryQueueTransport()});
    await queue.producer.add("traced", "work", {orderId: 7});
    await settle(40);
    const span = spans.find(item => item.name === "bullmq.process traced");
    expect(span).toBeDefined();
    expect(span.attributes["messaging.system"]).toBe("bullmq");
    expect(span.attributes["messaging.destination.name"]).toBe("traced");
    expect(span.attributes["bullmq.job.name"]).toBe("work");
    expect(span.attributes["bullmq.attempt"]).toBe(1);
    expect(span.attributes["typeix.bullmq.controller"]).toBe("TracedController");
    expect(span.status).toBeUndefined();
    expect(span.ended).toBe(true);
    await queue.stop();
  });
});
