import {
  BullMQConfiguration,
  bullmqConfigurationOf,
  mergeBullMQConfiguration,
  validateBullMQConfiguration
} from "./configuration";
import {
  BullMQController,
  bullmqControllerOf
} from "./controller";
import {Job, OnJobError} from "./handlers";

describe("BullMQConfiguration", () => {

  it("should store a copy of the declared configuration", () => {
    @BullMQConfiguration({connection: {host: "localhost", port: 6379}, prefix: "orders"})
    class Application {
    }
    const stored = bullmqConfigurationOf(Application);
    expect(stored).toEqual({
      connection: {host: "localhost", port: 6379},
      prefix: "orders",
      defaultJobOptions: {}
    });
    expect(bullmqConfigurationOf(class Plain {})).toBeUndefined();
  });

  it("should refuse an invalid configuration at class definition", () => {
    expect(() => BullMQConfiguration(null as any)).toThrow(/configuration must be an object/);
    expect(() => BullMQConfiguration({} as any)).toThrow(/connection is required/);
    expect(() => BullMQConfiguration({connection: 42 as any})).toThrow(/connection must be an object/);
    expect(() => BullMQConfiguration({connection: {}, prefix: ""})).toThrow(/prefix must be a non-empty string/);
    expect(() => BullMQConfiguration({connection: {}, concurrency: 0})).toThrow(/concurrency must be a positive integer/);
    expect(() => BullMQConfiguration({connection: {}, concurrency: 1.5})).toThrow(/concurrency must be a positive integer/);
    expect(() => BullMQConfiguration({connection: {}, autoStart: "yes" as any})).toThrow(/autoStart must be a boolean/);
  });

  it("should allow a missing connection when a transport is supplied", () => {
    expect(() => validateBullMQConfiguration({concurrency: 2}, false)).not.toThrow();
    expect(() => validateBullMQConfiguration({connection: "redis://localhost:6379"})).not.toThrow();
    expect(() => validateBullMQConfiguration({connection: ""})).toThrow(/connection is required/);
  });

  it("should merge explicit configuration over the declaration per key", () => {
    const declared = {
      connection: {host: "declared"},
      prefix: "declared",
      concurrency: 2,
      defaultJobOptions: {attempts: 2, backoff: {type: "fixed", delay: 10}}
    };
    const merged = mergeBullMQConfiguration(declared, {
      connection: {host: "explicit"},
      defaultJobOptions: {attempts: 5}
    });
    expect(merged.connection).toEqual({host: "explicit"});
    expect(merged.prefix).toBe("declared");
    expect(merged.concurrency).toBe(2);
    expect(merged.defaultJobOptions).toEqual({
      attempts: 5,
      backoff: {type: "fixed", delay: 10}
    });
    expect(mergeBullMQConfiguration(undefined, undefined)).toEqual({defaultJobOptions: {}});
  });
});

describe("BullMQController", () => {

  it("should store defaults and metadata", () => {
    @BullMQController({queue: "emails"})
    class EmailsController {
      @Job("send")
      async send(): Promise<void> {
        /** noop */
      }

      @OnJobError()
      async failed(): Promise<void> {
        /** noop */
      }
    }
    expect(bullmqControllerOf(EmailsController)).toEqual({
      queue: "emails",
      providers: [],
      interceptors: [],
      scope: "job",
      concurrency: undefined
    });
    expect(bullmqControllerOf(class Plain {})).toBeUndefined();
  });

  it("should keep explicit scope, concurrency, providers and interceptors", () => {
    class Service {
    }
    const interceptor = {intercept: async (_context: any, next: () => Promise<unknown>): Promise<unknown> => next()};
    @BullMQController({
      queue: "jobs",
      providers: [Service],
      interceptors: [interceptor],
      scope: "worker",
      concurrency: 4
    })
    class JobsController {
    }
    const metadata = bullmqControllerOf(JobsController)!;
    expect(metadata.scope).toBe("worker");
    expect(metadata.concurrency).toBe(4);
    expect(metadata.providers).toEqual([Service]);
    expect(metadata.interceptors).toEqual([interceptor]);
  });

  it("should refuse an invalid controller", () => {
    expect(() => BullMQController(null as any)).toThrow(/queue is required/);
    expect(() => BullMQController({queue: ""})).toThrow(/queue is required/);
    expect(() => BullMQController({queue: "q", scope: "bad" as any})).toThrow(/scope must be/);
    expect(() => BullMQController({queue: "q", concurrency: 0})).toThrow(/concurrency must be a positive integer/);
    expect(() => BullMQController({queue: "q", concurrency: 2.5})).toThrow(/concurrency must be a positive integer/);
  });
});

describe("Job decorators", () => {

  it("should refuse an empty job name and allow the catch-all", () => {
    expect(() => Job("")).toThrow(/a job name is required/);
    expect(() => Job(undefined as any)).toThrow(/a job name is required/);
    expect(() => Job("*")).not.toThrow();
  });
});
