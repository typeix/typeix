import {createModuleInjector, RootModule} from "@typeix/resty";
import {BullMQController} from "../decorators/controller";
import {Job, OnJobError} from "../decorators/handlers";
import {getBullMQDefinitions, BullMQDefinition} from "./discovery";
import {matchesJobName, validateDefinitions} from "./validate";

function appOf(controllers: Array<Function>): Function {
  @RootModule({shared_providers: [], controllers})
  class Application {
  }
  return Application;
}

describe("getBullMQDefinitions", () => {

  it("should collect controllers, handlers and the error hook from the module graph", async () => {
    @BullMQController({queue: "emails", scope: "worker", concurrency: 2})
    class EmailsController {
      @Job("send")
      async send(): Promise<void> {
        /** noop */
      }

      @Job("*")
      async any(): Promise<void> {
        /** noop */
      }

      @OnJobError()
      async failed(): Promise<void> {
        /** noop */
      }
    }

    @BullMQController({queue: "reports"})
    class ReportsController {
      @Job("daily")
      async daily(): Promise<void> {
        /** noop */
      }
    }

    @BullMQController({queue: "empty"})
    class EmptyController {
    }

    const {moduleInjector} = await createModuleInjector(appOf([EmailsController, ReportsController, EmptyController]));
    const definitions = getBullMQDefinitions(moduleInjector);
    expect(definitions.map(item => item.queue).sort()).toEqual(["emails", "empty", "reports"]);
    const emails = definitions.find(item => item.queue === "emails") as BullMQDefinition;
    expect(emails.scope).toBe("worker");
    expect(emails.concurrency).toBe(2);
    expect(emails.handlers.map(handler => handler.name)).toEqual(["send", "*"]);
    expect(emails.error?.propertyKey).toBe("failed");
    expect(emails.prototype).toBe(EmailsController);
    expect(emails.allMetadata.length).toBeGreaterThan(0);
    const reports = definitions.find(item => item.queue === "reports") as BullMQDefinition;
    expect(reports.scope).toBe("job");
    expect(reports.concurrency).toBeUndefined();
    expect(reports.error).toBeUndefined();
  });
});

describe("validateDefinitions", () => {

  function definition(overrides: Partial<BullMQDefinition> = {}): BullMQDefinition {
    class Controller {
    }
    return {
      provider: {provide: Controller},
      module: {provide: class Module {}},
      queue: "default",
      providers: [],
      interceptors: [],
      scope: "job",
      handlers: [{metadata: {} as any, propertyKey: "handle", name: "job"}],
      allMetadata: [],
      prototype: Controller,
      ...overrides
    };
  }

  it("should accept valid definitions", () => {
    expect(() => validateDefinitions([
      definition({queue: "a"}),
      definition({queue: "a", handlers: [{metadata: {} as any, propertyKey: "wild", name: "*"}]})
    ])).not.toThrow();
  });

  it("should refuse a controller with no @Job handler", () => {
    expect(() => validateDefinitions([definition({handlers: []})])).toThrow(/declares no @Job handler/);
  });

  it("should refuse a job name claimed twice on one queue", () => {
    class FirstController {
    }
    class SecondController {
    }
    expect(() => validateDefinitions([
      definition({queue: "q", prototype: FirstController, provider: {provide: FirstController}}),
      definition({queue: "q", prototype: SecondController, provider: {provide: SecondController}})
    ])).toThrow(/job "job" on queue "q" is claimed by FirstController and SecondController/);
    /** the same name on another queue is fine */
    expect(() => validateDefinitions([
      definition({queue: "a"}),
      definition({queue: "b"})
    ])).not.toThrow();
  });

  it("should refuse conflicting concurrency for one queue", () => {
    class FirstController {
    }
    class SecondController {
    }
    expect(() => validateDefinitions([
      definition({queue: "q", concurrency: 2, prototype: FirstController, provider: {provide: FirstController}}),
      definition({
        queue: "q",
        concurrency: 4,
        handlers: [{metadata: {} as any, propertyKey: "other", name: "other"}],
        prototype: SecondController,
        provider: {provide: SecondController}
      })
    ])).toThrow(/queue "q" has conflicting concurrency: FirstController declares 2, SecondController declares 4/);
    expect(() => validateDefinitions([
      definition({queue: "q", concurrency: 2}),
      definition({
        queue: "q",
        concurrency: 2,
        handlers: [{metadata: {} as any, propertyKey: "other", name: "other"}]
      })
    ])).not.toThrow();
  });

  it("should match exact job names and the catch-all", () => {
    expect(matchesJobName("send", "send")).toBe(true);
    expect(matchesJobName("send", "other")).toBe(false);
    expect(matchesJobName("*", "anything")).toBe(true);
  });
});
