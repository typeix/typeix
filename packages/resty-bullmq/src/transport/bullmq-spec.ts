import {BullMQJsClient, BullMQJsTransport, jobToSeam, snapshotOf} from "./bullmq";
import {BullMQError} from "./types";

class FakeUnrecoverableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnrecoverableError";
  }
}

class FakeQueue {
  static created: Array<FakeQueue> = [];
  readonly name: string;
  readonly opts: any;
  readonly added: Array<any> = [];
  readonly jobs = new Map<string, any>();
  closeCount = 0;
  private counter = 0;

  constructor(name: string, opts: any) {
    this.name = name;
    this.opts = opts;
    FakeQueue.created.push(this);
  }

  async add(name: string, data: unknown, opts?: any): Promise<any> {
    const id = opts?.jobId ?? String(++this.counter);
    const job = {
      id,
      name,
      queueName: this.name,
      data,
      attemptsMade: 0,
      timestamp: 1700000000000,
      opts: opts ?? {},
      progress: undefined as any,
      returnvalue: undefined as any,
      failedReason: undefined as any,
      state: "completed",
      updateProgress: async (value: any): Promise<void> => {
        job.progress = value;
      },
      log: async (message: string): Promise<number> => {
        void message;
        return 1;
      },
      getState: async (): Promise<string> => job.state
    };
    this.jobs.set(id, job);
    this.added.push({name, data, opts});
    return job;
  }

  async addBulk(items: Array<any>): Promise<Array<any>> {
    const result: Array<any> = [];
    for (const item of items) {
      result.push(await this.add(item.name, item.data, item.opts));
    }
    return result;
  }

  async getJob(id: string): Promise<any> {
    return this.jobs.get(id);
  }

  async getJobCounts(): Promise<any> {
    return {waiting: 1, active: 2, completed: 3, failed: 4, delayed: 5};
  }

  async close(): Promise<void> {
    this.closeCount++;
  }
}

class FakeWorker {
  static created: Array<FakeWorker> = [];
  readonly name: string;
  readonly processor: (job: any) => Promise<any>;
  readonly opts: any;
  readonly listeners: Record<string, Array<Function>> = {};
  ready = false;
  closeCount = 0;

  constructor(name: string, processor: (job: any) => Promise<any>, opts: any) {
    this.name = name;
    this.processor = processor;
    this.opts = opts;
    FakeWorker.created.push(this);
  }

  on(event: string, listener: Function): this {
    this.listeners[event] = [...(this.listeners[event] ?? []), listener];
    return this;
  }

  emit(event: string, ...args: Array<any>): void {
    for (const listener of this.listeners[event] ?? []) {
      listener(...args);
    }
  }

  async waitUntilReady(): Promise<void> {
    this.ready = true;
  }

  async close(): Promise<void> {
    this.closeCount++;
  }
}

function client(): BullMQJsClient {
  return {
    Queue: FakeQueue as any,
    Worker: FakeWorker as any,
    UnrecoverableError: FakeUnrecoverableError as any
  };
}

function fakeJob(overrides: any = {}): any {
  const calls = {progress: [] as Array<any>, logs: [] as Array<string>};
  const job: any = {
    id: 7,
    name: "send",
    queueName: "emails",
    data: {to: "a@example.com"},
    attemptsMade: 1,
    timestamp: 1700000000000,
    opts: {attempts: 3, delay: 0},
    updateProgress: async (progress: any): Promise<void> => {
      calls.progress.push(progress);
    },
    log: async (message: string): Promise<number> => {
      calls.logs.push(message);
      return 1;
    },
    ...overrides
  };
  job.__calls = calls;
  return job;
}

beforeEach(() => {
  FakeQueue.created.length = 0;
  FakeWorker.created.length = 0;
});

describe("BullMQJsTransport", () => {

  it("should create one Queue per name with the configured options", async () => {
    const transport = new BullMQJsTransport({
      connection: {host: "redis", port: 6379},
      prefix: "orders",
      defaultJobOptions: {attempts: 2}
    }, client());
    const first = await transport.queue("emails");
    const second = await transport.queue("emails");
    expect(first).toBe(second);
    expect(FakeQueue.created).toHaveLength(1);
    expect(FakeQueue.created[0].opts).toEqual({
      connection: {host: "redis", port: 6379},
      prefix: "orders",
      defaultJobOptions: {attempts: 2}
    });
  });

  it("should map add, addBulk, getJob, counts and close", async () => {
    const transport = new BullMQJsTransport({connection: {}}, client());
    const seam = await transport.queue("emails");
    expect(await seam.add("send", {to: "a"}, {jobId: "id-1"})).toEqual({id: "id-1"});
    const added = await seam.add("send", {to: "b"}, {attempts: 2});
    expect(added.id).toBe("1");
    const bulk = await seam.addBulk!([
      {name: "one", data: {}, opts: {jobId: "b-1"}},
      {name: "two", data: {}}
    ]);
    expect(bulk.map(item => item.id)).toEqual(["b-1", "2"]);
    expect(await seam.getJob("missing")).toBeUndefined();
    const snapshot = await seam.getJob("id-1");
    expect(snapshot).toMatchObject({
      id: "id-1",
      name: "send",
      queue: "emails",
      data: {to: "a"},
      state: "completed",
      attemptsMade: 0
    });
    expect(await seam.counts()).toEqual({waiting: 1, active: 2, completed: 3, failed: 4, delayed: 5});
    await seam.close();
    await seam.close();
    expect(FakeQueue.created[0].closeCount).toBe(1);
  });

  it("should fall back to a loop when addBulk or close is missing", async () => {
    class MinimalQueue extends FakeQueue {
    }
    (MinimalQueue.prototype as any).addBulk = undefined;
    (MinimalQueue.prototype as any).close = undefined;
    const transport = new BullMQJsTransport({}, {
      Queue: MinimalQueue as any,
      Worker: FakeWorker as any
    });
    const seam = await transport.queue("minimal");
    const result = await seam.addBulk!([
      {name: "a", data: {}},
      {name: "b", data: {}}
    ]);
    expect(result.map(item => item.id)).toEqual(["1", "2"]);
    await expect(seam.close()).resolves.toBeUndefined();
    expect(await seam.getJob("1")).toMatchObject({state: "completed"});
  });

  it("should use unknown state when getJob lacks getState", async () => {
    const transport = new BullMQJsTransport({}, client());
    const seam = await transport.queue("emails");
    const fake = FakeQueue.created[0];
    const job = await fake.add("send", {});
    delete job.getState;
    expect((await seam.getJob(job.id))?.state).toBe("unknown");
  });

  it("should create workers with concurrency and expose events", async () => {
    const transport = new BullMQJsTransport({connection: {host: "redis"}, prefix: "p"}, client());
    const seen: Array<any> = [];
    const seam = await transport.worker({queue: "emails", concurrency: 3}, async job => {
      seen.push(job);
      await job.updateProgress(75);
      await job.log("step");
      return "result";
    });
    expect(FakeWorker.created[0].name).toBe("emails");
    expect(FakeWorker.created[0].opts).toEqual({connection: {host: "redis"}, prefix: "p", concurrency: 3});
    const raw = fakeJob();
    const result = await FakeWorker.created[0].processor(raw);
    expect(result).toBe("result");
    expect(seen[0]).toMatchObject({
      id: "7",
      name: "send",
      queue: "emails",
      attempt: 2,
      attempts: 3,
      data: {to: "a@example.com"}
    });
    expect(raw.__calls.progress).toEqual([75]);
    expect(raw.__calls.logs).toEqual(["step"]);

    const errors: Array<any> = [];
    seam.onError(error => errors.push(error));
    seam.onError(() => {
      throw new Error("listener failed");
    });
    seam.onError(error => errors.push(error.message));
    FakeWorker.created[0].emit("error", new Error("redis down"));
    expect(errors).toEqual([new Error("redis down"), "redis down"]);
    await seam.waitUntilReady?.();
    expect(FakeWorker.created[0].ready).toBe(true);
    await seam.close();
    await seam.close();
    expect(FakeWorker.created[0].closeCount).toBe(1);
  });

  it("should default worker concurrency to one and survive a missing waitUntilReady", async () => {
    class NoReadyWorker extends FakeWorker {
    }
    (NoReadyWorker.prototype as any).waitUntilReady = undefined;
    const transport = new BullMQJsTransport({}, {
      Queue: FakeQueue as any,
      Worker: NoReadyWorker as any
    });
    const seam = await transport.worker({queue: "emails"}, async () => "ok");
    expect(FakeWorker.created[0].opts.concurrency).toBe(1);
    await expect(seam.waitUntilReady?.()).resolves.toBeUndefined();
    await seam.close();
  });

  it("should wrap non-retryable errors in UnrecoverableError and keep other errors", async () => {
    const transport = new BullMQJsTransport({}, client());
    await transport.worker({queue: "emails"}, async job => {
      if (job.data.kind === "permanent") {
        throw new BullMQError("refused", false);
      }
      if (job.data.kind === "named") {
        const error = new Error("named");
        error.name = "UnrecoverableError";
        throw error;
      }
      throw new Error("transient");
    });
    const processor = FakeWorker.created[0].processor;
    await expect(processor(fakeJob({data: {kind: "permanent"}})))
      .rejects.toBeInstanceOf(FakeUnrecoverableError);
    await expect(processor(fakeJob({data: {kind: "named"}})))
      .rejects.toMatchObject({name: "UnrecoverableError", message: "named"});
    await expect(processor(fakeJob({data: {kind: "other"}})))
      .rejects.toThrow("transient");
  });

  it("should keep the original error when the client has no UnrecoverableError", async () => {
    const transport = new BullMQJsTransport({}, {
      Queue: FakeQueue as any,
      Worker: FakeWorker as any
    });
    await transport.worker({queue: "emails"}, async () => {
      throw new BullMQError("refused", false);
    });
    await expect(FakeWorker.created[0].processor(fakeJob())).rejects.toBeInstanceOf(BullMQError);
  });

  it("should disconnect workers and queues", async () => {
    const transport = new BullMQJsTransport({}, client());
    const queue = await transport.queue("emails");
    const worker = await transport.worker({queue: "emails"}, async () => "ok");
    await transport.disconnect();
    expect(FakeQueue.created[0].closeCount).toBe(1);
    expect(FakeWorker.created[0].closeCount).toBe(1);
    await queue.close();
    expect(FakeQueue.created[0].closeCount).toBe(1);
    await worker.close();
    expect(FakeWorker.created[0].closeCount).toBe(1);
    await transport.disconnect();
  });

  it("should map a minimal job and snapshot with defaults", async () => {
    const seamJob = jobToSeam({}, "queue");
    expect(seamJob).toMatchObject({
      id: "",
      name: "",
      queue: "queue",
      attempt: 1,
      attempts: 1,
      opts: {attempts: 1}
    });
    await expect(seamJob.updateProgress(1)).resolves.toBeUndefined();
    await expect(seamJob.log("x")).resolves.toBeUndefined();
    const snapshot = snapshotOf({}, "queue", "waiting");
    expect(snapshot).toEqual({
      id: "",
      name: "",
      queue: "queue",
      data: undefined,
      state: "waiting",
      attemptsMade: 0
    });
    const full = jobToSeam({
      id: 1,
      name: "n",
      queueName: "real",
      data: {x: 1},
      attemptsMade: 2,
      opts: {attempts: 4},
      timestamp: 5,
      updateProgress: async () => undefined,
      log: async () => 1
    }, "ignored");
    expect(full).toMatchObject({id: "1", queue: "real", attempt: 3, attempts: 4, timestamp: 5});
    expect(snapshotOf({id: 1, name: "n", data: {x: 1}, attemptsMade: 2, progress: 5, returnvalue: 6}, "q", "done"))
      .toMatchObject({queue: "q", progress: 5, returnvalue: 6});
  });
});
