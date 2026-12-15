import {Inject, Injectable, RootModule} from "@typeix/resty";
import {BullMQConfiguration} from "../decorators/configuration";
import {BullMQController} from "../decorators/controller";
import {Job, OnJobError} from "../decorators/handlers";
import type {
  BullMQJobContext
} from "../decorators/params";
import {
  JOB_DATA,
  JobAttempt,
  JobContext,
  JobData,
  JobFailure,
  JobId,
  JobName,
  JobQueue,
  JobTimestamp
} from "../decorators/params";
import {MemoryQueueTransport} from "../transport/memory";
import {BullMQError} from "../transport/types";
import {BullMQInterceptor} from "./interceptors";
import {QueueProducer} from "./producer";
import {pipeBullMQ} from "./server";

const log: Array<any> = [];
const errors: Array<any> = [];
let jobInstances = 0;
let workerInstances = 0;
let singletonInstances = 0;
const interceptorOrder: Array<string> = [];

function settle(ms = 20): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

@Injectable()
class PayloadService {
  @Inject(JOB_DATA) payload: any;
}

@BullMQController({queue: "emails", providers: [PayloadService]})
class EmailsController {
  constructor(private readonly producer: QueueProducer) {
  }

  @Job("send-email")
  async send(
    @JobData() data: any,
    @JobName() name: string,
    @JobId() id: string,
    @JobQueue() queue: string,
    @JobAttempt() attempt: number,
    @JobTimestamp() timestamp: number,
    @JobContext() context: BullMQJobContext,
    @Inject(PayloadService) service: PayloadService
  ): Promise<any> {
    await context.updateProgress(50);
    await context.log("sending");
    log.push({
      kind: "send",
      data,
      name,
      id,
      queue,
      attempt,
      timestamp,
      service: service.payload,
      contextId: context.id
    });
    if (data.followUp === true) {
      await this.producer.add("emails", "audit", {orderId: data.orderId});
    }
    return {sent: data.to};
  }

  @Job("audit")
  async audit(@JobData() data: any): Promise<void> {
    log.push({kind: "audit", data});
  }
}

@BullMQController({queue: "job-scope"})
class JobScopeController {
  @Inject(JOB_DATA) data: any;
  readonly seq: number = ++jobInstances;

  afterConstruct(): void {
    log.push({kind: "job-instance", seq: this.seq, data: this.data});
  }

  @Job("work")
  async work(): Promise<void> {
    /** noop */
  }
}

@BullMQController({queue: "worker-scope", scope: "worker"})
class WorkerScopeController {
  readonly seq: number;

  constructor() {
    this.seq = ++workerInstances;
    log.push({kind: "worker-instance", seq: this.seq});
  }

  @Job("work")
  async work(@JobData() data: any): Promise<void> {
    log.push({kind: "worker-work", seq: this.seq, data});
  }
}

@BullMQController({queue: "singleton-scope", scope: "singleton"})
class SingletonScopeController {
  readonly seq: number;

  constructor() {
    this.seq = ++singletonInstances;
    log.push({kind: "singleton-instance", seq: this.seq});
  }

  @Job("work")
  async work(@JobData() data: any): Promise<void> {
    log.push({kind: "singleton-work", seq: this.seq, data});
  }
}

@BullMQController({queue: "errors"})
class ErrorsController {
  @Job("flaky")
  async flaky(@JobData() data: any, @JobAttempt() attempt: number): Promise<void> {
    log.push({kind: "flaky", data, attempt});
    throw new Error("boom");
  }

  @Job("permanent")
  async permanent(@JobData() data: any, @JobAttempt() attempt: number): Promise<void> {
    log.push({kind: "permanent", data, attempt});
    throw new BullMQError("refused", false);
  }

  @OnJobError()
  async failed(
    @JobFailure() error: Error,
    @JobData() data: any,
    @JobName() name: string,
    @JobAttempt() attempt: number
  ): Promise<void> {
    errors.push({message: error.message, data, name, attempt});
  }
}

@BullMQController({queue: "hook-failure"})
class ThrowingHookController {
  @Job("work")
  async work(): Promise<void> {
    throw new Error("handler failed");
  }

  @OnJobError()
  async failed(): Promise<void> {
    throw new Error("hook failed");
  }
}

@BullMQController({queue: "empty"})
class EmptyQueueController {
}

@BullMQController({queue: "duplicate"})
class DuplicateA {
  @Job("same")
  async handle(): Promise<void> {
    /** noop */
  }
}

@BullMQController({queue: "duplicate"})
class DuplicateB {
  @Job("same")
  async handle(): Promise<void> {
    /** noop */
  }
}

@BullMQController({queue: "conflict", concurrency: 1})
class ConflictA {
  @Job("a")
  async handle(): Promise<void> {
    /** noop */
  }
}

@BullMQController({queue: "conflict", concurrency: 2})
class ConflictB {
  @Job("b")
  async handle(): Promise<void> {
    /** noop */
  }
}

@BullMQController({queue: "wild"})
class WildcardController {
  @Job("*")
  async handle(@JobName() name: string, @JobData() data: any): Promise<void> {
    log.push({kind: "wild", name, data});
  }
}

@BullMQController({queue: "mixed"})
class MixedExactController {
  @Job("exact")
  async exact(): Promise<void> {
    log.push({kind: "mixed-exact"});
  }
}

@BullMQController({queue: "mixed"})
class MixedWildcardController {
  @Job("*")
  async handle(@JobName() name: string): Promise<void> {
    log.push({kind: "mixed-wild", name});
  }
}

const controllerInterceptor: BullMQInterceptor = {
  async intercept(context, next): Promise<unknown> {
    interceptorOrder.push(`controller:${context.path}:${context.jobName}:${context.jobId}:${context.attempt}`);
    const result: any = await next();
    return {...result, wrapped: true};
  }
};

const applicationInterceptor: BullMQInterceptor = {
  async intercept(context, next): Promise<unknown> {
    interceptorOrder.push(`app:${context.data?.mode ?? "pass"}`);
    if (context.data?.mode === "refuse") {
      throw new BullMQError("forbidden", false);
    }
    return await next();
  }
};

@BullMQController({queue: "intercepted", interceptors: [controllerInterceptor]})
class InterceptedController {
  @Job("work")
  async work(@JobData() data: any): Promise<any> {
    return {value: data.value};
  }

  @Job("fail")
  async fail(): Promise<void> {
    throw new Error("handler failed");
  }

  @OnJobError()
  async onError(@JobFailure() error: Error): Promise<void> {
    errors.push({message: error.message});
  }
}

function appOf(controllers: Array<Function>, config?: any): Function {
  @RootModule({shared_providers: [], controllers})
  class Application {
  }
  if (config !== undefined) {
    BullMQConfiguration(config)(Application);
  }
  return Application;
}

beforeEach(() => {
  log.length = 0;
  errors.length = 0;
  interceptorOrder.length = 0;
  jobInstances = 0;
  workerInstances = 0;
  singletonInstances = 0;
});

describe("pipeBullMQ", () => {

  it("should process a job, inject job values and enqueue a follow-up through the producer", async () => {
    const transport = new MemoryQueueTransport();
    const queue = await pipeBullMQ(appOf([EmailsController]), {transport});
    expect(queue.health().status).toBe("up");
    expect(queue.health().queues).toEqual([{
      queue: "emails",
      running: true,
      handlers: ["send-email", "audit"],
      concurrency: 1
    }]);
    const enqueued = await queue.producer.add(
      "emails",
      "send-email",
      {to: "a@example.com", orderId: 1, followUp: true}
    );
    await settle(40);
    const send = log.find(entry => entry.kind === "send");
    expect(send).toMatchObject({
      data: {to: "a@example.com", orderId: 1, followUp: true},
      name: "send-email",
      id: enqueued.id,
      queue: "emails",
      attempt: 1,
      service: {to: "a@example.com", orderId: 1, followUp: true},
      contextId: enqueued.id
    });
    expect(typeof send.timestamp).toBe("number");
    expect(log.find(entry => entry.kind === "audit")).toMatchObject({
      data: {orderId: 1}
    });
    expect(await queue.producer.getJob("emails", enqueued.id)).toMatchObject({
      state: "completed",
      progress: 50,
      returnvalue: {sent: "a@example.com"}
    });
    expect((await queue.producer.counts("emails")).completed).toBe(2);
    await queue.stop();
    expect(queue.health().status).toBe("down");
    await queue.stop();
    await expect(queue.producer.add("emails", "audit", {})).rejects.toThrow(/no transport is attached/);
  });

  it("should build a new controller and providers per job by default", async () => {
    const queue = await pipeBullMQ(appOf([JobScopeController]), {transport: new MemoryQueueTransport()});
    await queue.producer.addBulk("job-scope", [
      {name: "work", data: {id: "a"}},
      {name: "work", data: {id: "b"}}
    ]);
    await settle(40);
    const instances = log.filter(entry => entry.kind === "job-instance");
    expect(instances.map(entry => entry.data)).toEqual([{id: "a"}, {id: "b"}]);
    expect(instances.map(entry => entry.seq)).toEqual([1, 2]);
    expect(jobInstances).toBe(2);
    await queue.stop();
  });

  it("should reuse a controller per worker and per process for the other scopes", async () => {
    const queue = await pipeBullMQ(
      appOf([WorkerScopeController, SingletonScopeController]),
      {transport: new MemoryQueueTransport()}
    );
    await queue.producer.add("worker-scope", "work", {n: 1});
    await queue.producer.add("worker-scope", "work", {n: 2});
    await queue.producer.add("singleton-scope", "work", {n: 1});
    await queue.producer.add("singleton-scope", "work", {n: 2});
    await settle(50);
    expect(workerInstances).toBe(1);
    expect(singletonInstances).toBe(1);
    expect(log.filter(entry => entry.kind === "worker-work").map(entry => entry.seq)).toEqual([1, 1]);
    expect(log.filter(entry => entry.kind === "singleton-work").map(entry => entry.seq)).toEqual([1, 1]);
    await queue.stop();
  });

  it("should retry to the configured attempts and call @OnJobError once on the final failure", async () => {
    const transport = new MemoryQueueTransport();
    const queue = await pipeBullMQ(appOf([ErrorsController]), {transport});
    await queue.producer.add("errors", "flaky", {id: 1}, {attempts: 2});
    await queue.producer.add("errors", "permanent", {id: 2}, {attempts: 3});
    await settle(60);
    expect(log.filter(entry => entry.kind === "flaky").map(entry => entry.attempt)).toEqual([1, 2]);
    expect(log.filter(entry => entry.kind === "permanent")).toHaveLength(1);
    expect(errors).toEqual(expect.arrayContaining([
      expect.objectContaining({message: "boom", data: {id: 1}, name: "flaky", attempt: 2}),
      expect.objectContaining({message: "refused", data: {id: 2}, name: "permanent", attempt: 1})
    ]));
    expect(errors).toHaveLength(2);
    const jobs = transport.jobs("errors");
    expect(jobs.find(job => job.data.id === 1)).toMatchObject({
      state: "failed",
      attemptsMade: 2,
      failedReason: "boom"
    });
    expect(jobs.find(job => job.data.id === 2)).toMatchObject({
      state: "failed",
      attemptsMade: 1,
      failedReason: "refused"
    });
    await queue.stop();
  });

  it("should log a throw from @OnJobError and keep the worker alive", async () => {
    const logged: Array<any> = [];
    const queue = await pipeBullMQ(appOf([ThrowingHookController]), {
      transport: new MemoryQueueTransport(),
      logger: {
        debug: message => logged.push(message),
        error: message => logged.push(message)
      }
    });
    await queue.producer.add("hook-failure", "work", {});
    await settle(40);
    expect(logged.some(message => String(message).includes("@OnJobError on ThrowingHookController threw: hook failed")))
      .toBe(true);
    expect(logged.some(message => String(message).startsWith("bullmq:"))).toBe(true);
    expect(logged.some(message => String(message).includes("started with work"))).toBe(true);
    await queue.stop();
  });

  it("should run interceptors application first and pass the handler result through", async () => {
    const transport = new MemoryQueueTransport();
    const queue = await pipeBullMQ(appOf([InterceptedController]), {
      transport,
      interceptors: [applicationInterceptor]
    });
    const enqueued = await queue.producer.add("intercepted", "work", {value: 7, mode: "pass"});
    await settle(30);
    expect(interceptorOrder).toEqual([
      "app:pass",
      `controller:/intercepted:work:${enqueued.id}:1`
    ]);
    expect(await queue.producer.getJob("intercepted", enqueued.id)).toMatchObject({
      state: "completed",
      returnvalue: {value: 7, wrapped: true}
    });
    await queue.stop();
  });

  it("should let an interceptor refuse a job without retrying", async () => {
    const queue = await pipeBullMQ(appOf([InterceptedController]), {
      transport: new MemoryQueueTransport(),
      interceptors: [applicationInterceptor]
    });
    const enqueued = await queue.producer.add("intercepted", "work", {value: 1, mode: "refuse"}, {attempts: 3});
    await settle(30);
    expect(interceptorOrder).toEqual(["app:refuse"]);
    expect(errors).toEqual([{message: "forbidden"}]);
    expect(await queue.producer.getJob("intercepted", enqueued.id)).toMatchObject({
      state: "failed",
      attemptsMade: 1,
      failedReason: "forbidden"
    });
    await queue.stop();
  });

  it("should call @OnJobError for a handler failure when attempts are exhausted", async () => {
    const queue = await pipeBullMQ(appOf([InterceptedController]), {transport: new MemoryQueueTransport()});
    await queue.producer.add("intercepted", "fail", {});
    await settle(30);
    expect(errors).toEqual([{message: "handler failed"}]);
    await queue.stop();
  });

  it("should resolve exact handlers before the wildcard of another controller", async () => {
    const queue = await pipeBullMQ(
      appOf([WildcardController, MixedExactController, MixedWildcardController]),
      {transport: new MemoryQueueTransport()}
    );
    await queue.producer.add("wild", "anything", {x: 1});
    await queue.producer.add("mixed", "exact", {});
    await queue.producer.add("mixed", "other", {});
    await settle(40);
    expect(log.find(entry => entry.kind === "wild")).toMatchObject({name: "anything", data: {x: 1}});
    expect(log.find(entry => entry.kind === "mixed-exact")).toBeDefined();
    expect(log.find(entry => entry.kind === "mixed-wild")).toMatchObject({name: "other"});
    await queue.stop();
  });

  it("should fail a job when no handler serves its name", async () => {
    const queue = await pipeBullMQ(appOf([EmailsController]), {transport: new MemoryQueueTransport()});
    const enqueued = await queue.producer.add("emails", "unknown", {});
    await settle(30);
    expect(await queue.producer.getJob("emails", enqueued.id)).toMatchObject({state: "failed"});
    expect((await queue.producer.getJob("emails", enqueued.id))?.failedReason)
      .toContain('no @Job handler for "unknown" on queue "emails"');
    await queue.stop();
  });

  it("should not consume before start when autoStart is off", async () => {
    const queue = await pipeBullMQ(appOf([EmailsController]), {
      transport: new MemoryQueueTransport(),
      autoStart: false
    });
    expect(queue.health().status).toBe("down");
    expect(queue.health().queues[0].running).toBe(false);
    await queue.producer.add("emails", "audit", {});
    await settle(15);
    expect(log).toHaveLength(0);
    await queue.start();
    await queue.start();
    expect(queue.health().status).toBe("up");
    await settle(30);
    expect(log).toHaveLength(1);
    await queue.stop();
    await queue.start();
    expect(queue.health().status).toBe("down");
  });

  it("should refuse an application without a controller, a missing connection, and invalid controllers", async () => {
    await expect(pipeBullMQ(appOf([]), {transport: new MemoryQueueTransport()}))
      .rejects.toThrow(/no controller found/);
    await expect(pipeBullMQ(appOf([EmailsController])))
      .rejects.toThrow(/connection is required/);
    await expect(pipeBullMQ(appOf([EmptyQueueController]), {transport: new MemoryQueueTransport()}))
      .rejects.toThrow(/declares no @Job handler/);
    await expect(pipeBullMQ(appOf([DuplicateA, DuplicateB]), {transport: new MemoryQueueTransport()}))
      .rejects.toThrow(/job "same" on queue "duplicate" is claimed by DuplicateA and DuplicateB/);
    await expect(pipeBullMQ(appOf([ConflictA, ConflictB]), {transport: new MemoryQueueTransport()}))
      .rejects.toThrow(/queue "conflict" has conflicting concurrency/);
  });

  it("should merge @BullMQConfiguration with the pipe options and apply default job options", async () => {
    const transport = new MemoryQueueTransport();
    const queue = await pipeBullMQ(
      appOf([ErrorsController], {
        connection: {host: "declared"},
        concurrency: 2,
        defaultJobOptions: {attempts: 2}
      }),
      {transport}
    );
    expect(queue.health().queues[0].concurrency).toBe(2);
    await queue.producer.add("errors", "flaky", {id: 9});
    await settle(50);
    expect(log.filter(entry => entry.kind === "flaky").map(entry => entry.attempt)).toEqual([1, 2]);
    expect(errors).toEqual([expect.objectContaining({message: "boom", data: {id: 9}, attempt: 2})]);
    await queue.stop();

    const overridden = await pipeBullMQ(
      appOf([EmailsController], {connection: {host: "declared"}, concurrency: 2}),
      {transport: new MemoryQueueTransport(), concurrency: 4}
    );
    expect(overridden.health().queues[0].concurrency).toBe(4);
    await overridden.stop();
  });

  it("should ignore a second pipeBullMQ call and return the existing handle", async () => {
    const app = appOf([EmailsController]);
    const warnings: Array<any> = [];
    const transport = new MemoryQueueTransport();
    const first = await pipeBullMQ(app, {transport});
    const second = await pipeBullMQ(app, {transport, logger: {warn: message => warnings.push(message)}});
    expect(second).toBe(first);
    expect(warnings.some(message => String(message).includes("already piped"))).toBe(true);
    await first.stop();
  });

  it("should replace a QueueProducer declared on the shared injector", async () => {
    @RootModule({shared_providers: [QueueProducer], controllers: [EmailsController]})
    class AppWithProducer {
    }
    const queue = await pipeBullMQ(AppWithProducer, {transport: new MemoryQueueTransport()});
    await queue.producer.add("emails", "audit", {orderId: 5});
    await settle(30);
    expect(log).toEqual([{kind: "audit", data: {orderId: 5}}]);
    await queue.stop();
  });

  it("should log worker-level errors through the configured logger", async () => {
    class HarnessTransport extends MemoryQueueTransport {
      listeners: Array<(error: Error) => void> = [];

      async worker(options: any, processor: any): Promise<any> {
        const seam = await super.worker(options, processor);
        return {
          waitUntilReady: seam.waitUntilReady,
          close: seam.close,
          onError: (listener: (error: Error) => void): void => {
            this.listeners.push(listener);
            seam.onError(listener);
          }
        };
      }

      fire(error: Error): void {
        for (const listener of this.listeners) {
          listener(error);
        }
      }
    }
    const harness = new HarnessTransport();
    const logged: Array<any> = [];
    const queue = await pipeBullMQ(appOf([EmailsController]), {
      transport: harness,
      logger: {error: message => logged.push(message)}
    });
    harness.fire(new Error("redis down"));
    expect(logged).toEqual([expect.stringContaining("worker error: redis down")]);
    await queue.stop();
  });
});
