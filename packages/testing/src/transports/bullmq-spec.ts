import {Inject, Injectable} from "@typeix/resty";
import {RootModule} from "@typeix/resty";
import {
  BullMQController,
  BullMQError,
  Job,
  JobAttempt,
  JobData,
  JobFailure,
  MemoryQueueTransport,
  OnJobError,
  pipeBullMQ
} from "@typeix/resty-bullmq";
import {waitFor} from "../helpers/http";
import {barrier, Barrier} from "../helpers/synchronization";

let jobInstances = 0;
let workerInstances = 0;
let singletonInstances = 0;
const jobRecords: Array<{id: string; instanceId: number; stateId: string}> = [];
const errorRecords: Array<{message: string; attempt: number; id?: string}> = [];
const retryRecords: Array<{id: string; attempt: number}> = [];
let jobGate: Barrier | undefined;

@Injectable()
class JobState {
  id = "";
}

@BullMQController({queue: "iso-jobs", providers: [JobState], concurrency: 20})
class JobScopedController {
  @Inject() state: JobState;
  readonly instanceId = ++jobInstances;

  @Job("work")
  async work(@JobData() data: {id: string}, @Inject(JobState) injectedState: JobState): Promise<object> {
    this.state.id = data.id;
    if (jobGate !== undefined) {
      await jobGate.wait();
    }
    jobRecords.push({id: data.id, instanceId: this.instanceId, stateId: injectedState.id});
    return {done: data.id};
  }
}

@BullMQController({queue: "iso-worker", scope: "worker", concurrency: 1})
class WorkerScopedController {
  readonly instanceId = ++workerInstances;

  @Job("work")
  async work(@JobData() data: {id: string}): Promise<void> {
    jobRecords.push({id: data.id, instanceId: this.instanceId, stateId: ""});
  }
}

@BullMQController({queue: "iso-singleton", scope: "singleton"})
class SingletonScopedController {
  readonly instanceId = ++singletonInstances;

  @Job("work")
  async work(@JobData() data: {id: string}): Promise<void> {
    jobRecords.push({id: data.id, instanceId: this.instanceId, stateId: ""});
  }
}

@BullMQController({queue: "iso-errors", providers: [JobState]})
class ErrorQueueController {
  @Job("retry")
  async retry(@JobData() data: {id: string}, @JobAttempt() attempt: number): Promise<object> {
    retryRecords.push({id: data.id, attempt});
    if (attempt < 2) {
      throw new Error("transient");
    }
    return {ok: true};
  }

  @Job("permanent")
  async permanent(@JobData() data: {id: string}): Promise<void> {
    throw new BullMQError(`refused ${data.id}`, false);
  }

  @OnJobError()
  async failed(
    @JobFailure() error: Error,
    @JobAttempt() attempt: number,
    @JobData() data: {id: string}
  ): Promise<void> {
    errorRecords.push({message: error.message, attempt, id: data.id});
  }
}

function appOf(controllers: Array<Function>) {
  @RootModule({shared_providers: [], providers: [], controllers})
  class Application {
  }
  return Application;
}

describe("BullMQ transport isolation", () => {

  beforeEach(() => {
    jobInstances = 0;
    workerInstances = 0;
    singletonInstances = 0;
    jobRecords.length = 0;
    errorRecords.length = 0;
    retryRecords.length = 0;
    jobGate = undefined;
  });

  it("should create a fresh controller and provider per job with the default job scope", async () => {
    const queue = await pipeBullMQ(appOf([JobScopedController]), {transport: new MemoryQueueTransport()});
    try {
      const jobs = Array.from({length: 20}, (_, index) => ({
        name: "work",
        data: {id: `job-${index}`}
      }));
      jobGate = barrier(jobs.length);
      await queue.producer.addBulk("iso-jobs", jobs);
      await waitFor(() => jobRecords.length === jobs.length);
      expect(jobInstances).toBe(jobs.length);
      expect(new Set(jobRecords.map(record => record.instanceId)).size).toBe(jobs.length);
      for (const record of jobRecords) {
        expect(record.stateId).toBe(record.id);
      }
    } finally {
      jobGate = undefined;
      await queue.stop();
    }
  });

  it("should reuse a controller within worker scope", async () => {
    const queue = await pipeBullMQ(appOf([WorkerScopedController]), {transport: new MemoryQueueTransport()});
    try {
      await queue.producer.add("iso-worker", "work", {id: "1"});
      await queue.producer.add("iso-worker", "work", {id: "2"});
      await waitFor(() => jobRecords.length === 2);
      expect(workerInstances).toBe(1);
      expect(jobRecords[0].instanceId).toBe(jobRecords[1].instanceId);
    } finally {
      await queue.stop();
    }
  });

  it("should reuse a controller across jobs in singleton scope", async () => {
    const queue = await pipeBullMQ(appOf([SingletonScopedController]), {transport: new MemoryQueueTransport()});
    try {
      await queue.producer.add("iso-singleton", "work", {id: "1"});
      await queue.producer.add("iso-singleton", "work", {id: "2"});
      await waitFor(() => jobRecords.length === 2);
      expect(singletonInstances).toBe(1);
      expect(jobRecords[0].instanceId).toBe(jobRecords[1].instanceId);
    } finally {
      await queue.stop();
    }
  });

  it("should retry, report failures, and keep processing later jobs", async () => {
    const transport = new MemoryQueueTransport();
    const queue = await pipeBullMQ(appOf([ErrorQueueController]), {transport});
    try {
      await queue.producer.add("iso-errors", "retry", {id: "flaky"}, {attempts: 2});
      await queue.producer.add("iso-errors", "permanent", {id: "bad"}, {attempts: 3});
      await waitFor(() => retryRecords.length === 2 && errorRecords.length === 1);
      expect(retryRecords).toEqual([{id: "flaky", attempt: 1}, {id: "flaky", attempt: 2}]);
      expect(errorRecords[0]).toMatchObject({message: "refused bad", attempt: 1, id: "bad"});
      await queue.producer.add("iso-errors", "retry", {id: "after"}, {attempts: 2});
      await waitFor(() => retryRecords.length === 4);
      expect(retryRecords[2]).toEqual({id: "after", attempt: 1});
    } finally {
      await queue.stop();
    }
  });

  it("should shut workers down and refuse new jobs after stop", async () => {
    const transport = new MemoryQueueTransport();
    const queue = await pipeBullMQ(appOf([JobScopedController]), {transport});
    await queue.stop();
    expect(queue.health().status).toBe("down");
    await expect(queue.producer.add("iso-jobs", "work", {id: "late"})).rejects.toThrow(/no transport is attached/);
    await queue.stop();
  });
});
