import {MemoryQueueTransport} from "./memory";
import {BullMQError} from "./types";

/** wait for timers and pending microtasks */
function settle(ms = 10): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

describe("MemoryQueueTransport", () => {

  it("should add, inspect and count jobs", async () => {
    const transport = new MemoryQueueTransport();
    const seam = await transport.queue("emails");
    expect(await seam.getJob("missing")).toBeUndefined();

    const first = await seam.add("send", {to: "a@example.com"});
    expect(first.id).toBe("1");
    expect(await seam.getJob(first.id)).toMatchObject({
      id: "1",
      name: "send",
      queue: "emails",
      data: {to: "a@example.com"},
      state: "waiting",
      attemptsMade: 0
    });
    expect(await seam.counts()).toEqual({
      waiting: 1,
      active: 0,
      completed: 0,
      failed: 0,
      delayed: 0,
      paused: 0
    });

    const fixed = await seam.add("send", {to: "b@example.com"}, {jobId: "fixed-id"});
    expect(fixed.id).toBe("fixed-id");
    const duplicate = await seam.add("send", {to: "c@example.com"}, {jobId: "fixed-id"});
    expect(duplicate.id).toBe("fixed-id");
    expect(transport.jobs("emails")).toHaveLength(2);
    expect(transport.jobs("other")).toEqual([]);
    expect(transport.jobs()).toHaveLength(2);

    const bulk = await seam.addBulk!([
      {name: "send", data: {to: "d@example.com"}},
      {name: "send", data: {to: "e@example.com"}}
    ]);
    expect(bulk.map(item => item.id)).toHaveLength(2);
    expect(transport.jobs("emails")).toHaveLength(4);
    await seam.close();
  });

  it("should process waiting jobs with the configured concurrency", async () => {
    const transport = new MemoryQueueTransport();
    const seam = await transport.queue("work");
    const started: Array<string> = [];
    const gates = new Map<string, () => void>();
    const worker = await transport.worker({queue: "work", concurrency: 2}, async job => {
      started.push(job.id);
      await new Promise<void>(resolve => {
        gates.set(job.id, resolve);
      });
      return job.data.value;
    });
    await worker.waitUntilReady?.();
    await seam.add("one", {value: 1});
    await seam.add("two", {value: 2});
    await seam.add("three", {value: 3});
    await settle();
    expect(started).toEqual(["1", "2"]);

    gates.get("1")?.();
    await settle();
    expect(started).toEqual(["1", "2", "3"]);
    expect(await seam.getJob("1")).toMatchObject({state: "completed", returnvalue: 1});

    const closing = worker.close();
    gates.get("2")?.();
    gates.get("3")?.();
    await closing;
    await worker.close();
    await seam.add("four", {value: 4});
    await settle();
    expect((await seam.getJob("4"))?.state).toBe("waiting");
    await transport.disconnect();
  });

  it("should default concurrency to one and waitUntilReady resolves", async () => {
    const transport = new MemoryQueueTransport();
    const seam = await transport.queue("work");
    const started: Array<string> = [];
    const gates = new Map<string, () => void>();
    const worker = await transport.worker({queue: "work"}, async job => {
      started.push(job.id);
      await new Promise<void>(resolve => {
        gates.set(job.id, resolve);
      });
    });
    await seam.add("a", {});
    await seam.add("b", {});
    await settle();
    expect(started).toEqual(["1"]);
    gates.get("1")?.();
    await settle();
    expect(started).toEqual(["1", "2"]);
    gates.get("2")?.();
    await settle();
    await transport.disconnect();
    await transport.disconnect();
  });

  it("should retry a retryable failure up to attempts and then complete", async () => {
    const transport = new MemoryQueueTransport();
    const seam = await transport.queue("retry");
    let calls = 0;
    const attemptsSeen: Array<number> = [];
    const worker = await transport.worker({queue: "retry"}, async job => {
      calls++;
      attemptsSeen.push(job.attempt);
      expect(job.attempts).toBe(2);
      if (calls === 1) {
        throw new Error("first attempt failed");
      }
      return "done";
    });
    const {id} = await seam.add("job", {}, {attempts: 2});
    await settle(30);
    expect(calls).toBe(2);
    expect(attemptsSeen).toEqual([1, 2]);
    expect(await seam.getJob(id)).toMatchObject({
      state: "completed",
      attemptsMade: 2,
      returnvalue: "done"
    });
    await worker.close();
  });

  it("should fail a job after the last attempt", async () => {
    const transport = new MemoryQueueTransport();
    const seam = await transport.queue("fail");
    let calls = 0;
    const worker = await transport.worker({queue: "fail"}, async () => {
      calls++;
      throw new Error("always fails");
    });
    const {id} = await seam.add("job", {});
    await settle(30);
    expect(calls).toBe(1);
    expect(await seam.getJob(id)).toMatchObject({
      state: "failed",
      attemptsMade: 1,
      failedReason: "always fails"
    });
    expect((await seam.counts()).failed).toBe(1);
    await worker.close();
  });

  it("should not retry an unrecoverable BullMQError", async () => {
    const transport = new MemoryQueueTransport();
    const seam = await transport.queue("permanent");
    let calls = 0;
    const worker = await transport.worker({queue: "permanent"}, async () => {
      calls++;
      throw new BullMQError("refused", false);
    });
    const {id} = await seam.add("job", {}, {attempts: 3});
    await settle(30);
    expect(calls).toBe(1);
    expect(await seam.getJob(id)).toMatchObject({state: "failed", failedReason: "refused"});
    await worker.close();
  });

  it("should not retry an UnrecoverableError by name", async () => {
    const transport = new MemoryQueueTransport();
    const seam = await transport.queue("unrecoverable");
    let calls = 0;
    const worker = await transport.worker({queue: "unrecoverable"}, async () => {
      calls++;
      const error = new Error("unrecoverable");
      error.name = "UnrecoverableError";
      throw error;
    });
    const {id} = await seam.add("job", {}, {attempts: 3});
    await settle(30);
    expect(calls).toBe(1);
    expect((await seam.getJob(id))?.state).toBe("failed");
    await worker.close();
  });

  it("should support a delayed retry backoff", async () => {
    const transport = new MemoryQueueTransport();
    const seam = await transport.queue("delayed");
    let calls = 0;
    const worker = await transport.worker({queue: "delayed"}, async () => {
      calls++;
      if (calls === 1) {
        throw new Error("retry later");
      }
      return "ok";
    });
    const {id} = await seam.add("job", {}, {attempts: 2, backoff: {type: "fixed", delay: 30}});
    await settle(5);
    expect((await seam.getJob(id))?.state).toBe("delayed");
    expect((await seam.counts()).delayed).toBe(1);
    await settle(80);
    expect(calls).toBe(2);
    expect((await seam.getJob(id))?.state).toBe("completed");
    await worker.close();
  });

  it("should expose progress, logs and the job handle during processing", async () => {
    const transport = new MemoryQueueTransport();
    const seam = await transport.queue("context");
    let observed: any;
    const worker = await transport.worker({queue: "context"}, async job => {
      observed = {
        id: job.id,
        name: job.name,
        queue: job.queue,
        attempt: job.attempt,
        attempts: job.attempts,
        timestamp: job.timestamp,
        opts: job.opts,
        data: job.data
      };
      await job.updateProgress({percent: 50});
      await job.log("working");
      return {finished: true};
    });
    const {id} = await seam.add("work", {n: 1}, {attempts: 4});
    await settle(20);
    const job = await seam.getJob(id);
    expect(job).toMatchObject({
      state: "completed",
      progress: {percent: 50},
      returnvalue: {finished: true}
    });
    expect(observed).toMatchObject({
      id,
      name: "work",
      queue: "context",
      attempt: 1,
      attempts: 4,
      data: {n: 1}
    });
    expect(typeof observed.timestamp).toBe("number");
    expect(observed.opts.attempts).toBe(4);
    await worker.close();
  });
});
