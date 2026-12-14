import {QueueProducer} from "./producer";
import {BullMQHealth} from "./health";
import {BullMQError, BullMQTransport, MemoryQueueTransport} from "../transport/index";

describe("QueueProducer", () => {

  it("should refuse use before the pipe attaches a transport and invalid arguments", async () => {
    const producer = new QueueProducer();
    await expect(producer.add("queue", "job")).rejects.toThrow(/no transport is attached/);
    const attached = new QueueProducer().attach(new MemoryQueueTransport());
    await expect(attached.add("", "job")).rejects.toThrow(/a queue name is required/);
    await expect(attached.add("queue", "")).rejects.toThrow(/a job name is required/);
    await expect(attached.addBulk("queue", [{name: ""}])).rejects.toThrow(/a job name is required/);
    attached.detach();
    await expect(attached.add("queue", "job")).rejects.toThrow(/no transport is attached/);
  });

  it("should merge default options and default data when adding a job", async () => {
    const calls: Array<any> = [];
    const transport: BullMQTransport = {
      queue: async () => ({
        add: async (name, data, opts) => {
          calls.push({name, data, opts});
          return {id: "job-1"};
        },
        getJob: async () => undefined,
        counts: async () => ({waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0}),
        close: async () => undefined
      }),
      worker: async () => ({onError: () => undefined, close: async () => undefined}),
      disconnect: async () => undefined
    };
    const producer = new QueueProducer().attach(transport, {attempts: 2, delay: 5});
    expect(await producer.add("emails", "send-email")).toEqual({
      id: "job-1",
      queue: "emails",
      name: "send-email"
    });
    expect(calls[0]).toEqual({name: "send-email", data: {}, opts: {attempts: 2, delay: 5}});
    expect(await producer.add("emails", "send-email", {to: "a"}, {attempts: 5})).toEqual({
      id: "job-1",
      queue: "emails",
      name: "send-email"
    });
    expect(calls[1].opts).toEqual({attempts: 5, delay: 5});
    expect(await producer.getJob("emails", "missing")).toBeUndefined();
    expect(await producer.counts("emails")).toEqual({
      waiting: 0,
      active: 0,
      completed: 0,
      failed: 0,
      delayed: 0
    });
  });

  it("should use addBulk when the seam supports it", async () => {
    const calls: Array<any> = [];
    const transport: BullMQTransport = {
      queue: async () => ({
        add: async () => ({id: "single"}),
        addBulk: async jobs => {
          calls.push(jobs);
          return jobs.map((_job, index) => ({id: `bulk-${index}`}));
        },
        getJob: async () => undefined,
        counts: async () => ({waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0}),
        close: async () => undefined
      }),
      worker: async () => ({onError: () => undefined, close: async () => undefined}),
      disconnect: async () => undefined
    };
    const producer = new QueueProducer().attach(transport, {attempts: 2});
    const result = await producer.addBulk("emails", [
      {name: "a", data: {x: 1}},
      {name: "b", opts: {attempts: 4}}
    ]);
    expect(result).toEqual([
      {id: "bulk-0", queue: "emails", name: "a"},
      {id: "bulk-1", queue: "emails", name: "b"}
    ]);
    expect(calls[0][0].opts).toEqual({attempts: 2});
    expect(calls[0][1].data).toEqual({});
    expect(calls[0][1].opts).toEqual({attempts: 4});
  });

  it("should fall back to one add per job when the seam has no addBulk", async () => {
    const calls: Array<any> = [];
    const transport: BullMQTransport = {
      queue: async () => ({
        add: async (name, data, opts) => {
          calls.push({name, data, opts});
          return {id: `single-${calls.length}`};
        },
        getJob: async () => undefined,
        counts: async () => ({waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0}),
        close: async () => undefined
      }),
      worker: async () => ({onError: () => undefined, close: async () => undefined}),
      disconnect: async () => undefined
    };
    const producer = new QueueProducer().attach(transport, {attempts: 2});
    const result = await producer.addBulk("emails", [
      {name: "a", data: {x: 1}},
      {name: "b"}
    ]);
    expect(result).toEqual([
      {id: "single-1", queue: "emails", name: "a"},
      {id: "single-2", queue: "emails", name: "b"}
    ]);
    expect(calls.map(call => call.opts)).toEqual([{attempts: 2}, {attempts: 2}]);
  });

  it("should expose BullMQError retryability", () => {
    const transient = new BullMQError("retry");
    expect(transient).toBeInstanceOf(Error);
    expect(transient).toBeInstanceOf(BullMQError);
    expect(transient.name).toBe("BullMQError");
    expect(transient.retryable).toBe(true);
    expect(new BullMQError("stop", false).retryable).toBe(false);
  });
});

describe("BullMQHealth", () => {

  it("should report up, down and empty states", () => {
    const up = new BullMQHealth([{
      queue: "emails",
      health: () => ({queue: "emails", running: true, handlers: ["send"], concurrency: 2})
    }]);
    expect(up.snapshot()).toMatchObject({
      status: "up",
      queues: [{queue: "emails", running: true, handlers: ["send"], concurrency: 2}]
    });
    expect(up.ready().ready).toBe(true);

    const down = new BullMQHealth([
      {queue: "a", health: () => ({queue: "a", running: false, handlers: [], concurrency: 1})},
      {queue: "b", health: () => ({queue: "b", running: true, handlers: [], concurrency: 1})}
    ]);
    expect(down.snapshot().status).toBe("down");
    expect(down.ready()).toMatchObject({ready: false});

    const empty = new BullMQHealth();
    expect(empty.snapshot().status).toBe("down");
    expect(empty.ready().ready).toBe(false);
  });
});
