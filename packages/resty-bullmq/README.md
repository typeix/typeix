<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# @typeix/resty-bullmq

[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

BullMQ queue workers and producers for the resty framework, with typeix dependency injection,
decorators and interceptors.

Write a controller and decorate a method with the job it handles. `bullmq` owns the queue on Redis —
waiting, active, completed and failed jobs, retries and concurrency — and this package owns the
integration: controllers discovered from the module graph, **a child injector per job** by default,
job values injected as parameters, interceptors and a producer published on the shared injector.

## Requirements

- Node.js `^26.0.0`
- `@typeix/resty` `^9.8.0-rc.0`
- A BullMQ-supported Redis driver (`ioredis`, or another driver BullMQ accepts) to talk to a real queue

## Installing

```bash
npm i @typeix/resty-bullmq bullmq ioredis
```

`bullmq` comes as a dependency. `ioredis` is an optional peer: install it when BullMQ connects with
connection options or a URL, or pass an already built Redis client as `connection`.

## Quick start

`src/emails.controller.ts`

```ts
import {BullMQController, Job, JobAttempt, JobData, JobId} from "@typeix/resty-bullmq";

export interface SendEmail {
  to: string;
  subject: string;
}

@BullMQController({queue: "emails"})
export class EmailsController {
  constructor(private readonly mailer: MailerService) {}

  @Job("send-email")
  async send(
    @JobData() payload: SendEmail,
    @JobId() id: string,
    @JobAttempt() attempt: number
  ): Promise<void> {
    await this.mailer.send(payload.to, payload.subject, {idempotencyKey: id, attempt});
  }
}
```

`src/main.ts`

```ts
import {RootModule} from "@typeix/resty";
import {BullMQConfiguration, pipeBullMQ} from "@typeix/resty-bullmq";

@BullMQConfiguration({
  connection: {host: "localhost", port: 6379},
  prefix: "orders"
})
@RootModule({
  shared_providers: [MailerService],
  controllers: [EmailsController]
})
class Application {}

const queue = await pipeBullMQ(Application);
process.on("SIGTERM", () => void queue.stop());
```

Enqueue from anywhere the injector reaches:

```ts
import {Injectable} from "@typeix/resty";
import {QueueProducer} from "@typeix/resty-bullmq";

@Injectable()
export class OrderPublisher {
  constructor(private readonly queue: QueueProducer) {}

  async created(order: OrderCreated): Promise<void> {
    await this.queue.add(
      "emails",
      "send-email",
      {to: order.email, subject: `Order ${order.id}`},
      {attempts: 3, backoff: {type: "fixed", delay: 1000}}
    );
  }
}
```

`pipeBullMQ` calls `createModuleInjector`, which reuses the graph `pipeServer` built, so a process
can serve HTTP and consume queues in the same application. A worker-only process needs no HTTP
server.

## Configuration

Declare defaults on the root module with `@BullMQConfiguration(config)`. `pipeBullMQ(Class, options)`
accepts the same fields and wins per key; `defaultJobOptions` merge one level.

```ts
@BullMQConfiguration({
  connection: {host: "localhost", port: 6379, password: process.env.REDIS_PASSWORD},
  prefix: "orders",
  concurrency: 4,
  defaultJobOptions: {attempts: 3, backoff: {type: "exponential", delay: 500}}
})
@RootModule({shared_providers: [], controllers: [EmailsController]})
class Application {}
```

| Option | Default | Meaning |
|---|---|---|
| `connection` | required without a transport | connection options object, a Redis URL string, or a Redis client |
| `prefix` | BullMQ default | key prefix shared by every queue and worker |
| `defaultJobOptions` | `{}` | options merged into every `QueueProducer.add` / `addBulk` call |
| `concurrency` | `1` | worker concurrency when a controller does not declare one |
| `autoStart` | `true` | start consuming when the pipe runs; `false` starts nothing until `handle.start()` |

The configuration is validated at class definition: a missing `connection`, a non-object
connection, an empty `prefix`, a non-positive integer `concurrency` or a non-boolean `autoStart`
fails with the option named.

`pipeBullMQ`'s third-tier options on top of `Partial<BullMQConfig>`:

| Option | Meaning |
|---|---|
| `transport` | a `BullMQTransport`; supplying one skips the `bullmq` client, makes `connection` optional, and is how tests use `MemoryQueueTransport` |
| `interceptors` | application-wide `BullMQInterceptor`s, run before any controller's own |
| `logger` | log sink, defaults to the application's `Logger` |

Merging helpers are exported as `mergeBullMQConfiguration(declared, explicit)` and
`bullmqConfigurationOf(Class)`.

## Controllers

`@BullMQController(options)` declares a queue controller. List the class in
`@RootModule({controllers})`; `pipeBullMQ` discovers it from the module graph.

```ts
@BullMQController({queue: "reports", concurrency: 2})
export class ReportsController {}
```

| Option | Meaning |
|---|---|
| `queue` | the queue to consume, required |
| `providers` | providers built for the controller in its child injector |
| `interceptors` | `BullMQInterceptor`s applied to every job of this controller |
| `scope` | instance lifetime: `"job"` (default), `"worker"` or `"singleton"` |
| `concurrency` | BullMQ worker concurrency for the queue |

Controllers that share a queue share one worker; they must agree on `concurrency` and must not
claim the same job name. A job name is claimed once per queue, and only one of the controllers of
that queue may declare `@Job("*")`.

## Handlers and parameters

`@Job(name)` marks a method as the handler for a job name. `@Job("*")` is a catch-all: it receives
names that have no exact handler on the same queue. An exact handler wins over the catch-all even
when they live on different controllers.

| Parameter | Injects |
|---|---|
| `@JobData()` | the job payload |
| `@JobName()` | the job name |
| `@JobId()` | the job id |
| `@JobQueue()` | the queue name |
| `@JobAttempt()` | the current attempt, starting at 1 |
| `@JobTimestamp()` | the creation timestamp, epoch milliseconds |
| `@JobContext()` | a `BullMQJobContext`: ids, attempt, `opts`, `updateProgress()`, `log()` |
| `@JobFailure()` | the error on an `@OnJobError()` hook |

```ts
@BullMQController({queue: "emails"})
export class EmailsController {
  @Job("send-email")
  async send(
    @JobData() payload: SendEmail,
    @JobContext() context: BullMQJobContext
  ): Promise<{sent: string}> {
    await context.updateProgress({percent: 10});
    await context.log("sending");
    return {sent: payload.to};
  }
}
```

A handler's return value becomes the BullMQ job's return value. A throw fails the job and lets
BullMQ apply the job's `attempts` and `backoff`.

### Job tokens in providers

The job tokens are also published on the child injector of a `scope: "job"` controller, so a
provider can read them with property injection:

```ts
@Injectable()
export class PayloadReader {
  @Inject(JOB_DATA) payload: SendEmail;
  @Inject(JOB_ID) id: string;
  @Inject(JOB_ATTEMPT) attempt: number;
}
```

Use property injection for these string tokens. For `scope: "worker"` and `scope: "singleton"` the
instance outlives a single job and is built without job values; take the job values on the handler
parameters instead, where they are resolved per job.

## Scopes

| Scope | Controllers and providers | Use when |
|---|---|---|
| `"job"` | a fresh child injector per job, destroyed when the job finishes | the default; isolates tenant or request state per job |
| `"worker"` | one instance per queue worker, built on the first job, destroyed on `stop()` | expensive per-worker clients that are safe to reuse across sequential/concurrent jobs |
| `"singleton"` | one instance for the process | stateless or explicitly shared services |

`scope: "job"` gives a queue job the same isolation an HTTP request has. Two jobs of the same queue
never share a controller instance or a provider built for that controller, and a tenant stored on a
request-scoped service cannot leak into the next job.

## Producer

`QueueProducer` is published on the shared injector by `pipeBullMQ`, so any module can inject it.

```ts
await queue.add("emails", "send-email", {to: "a@example.com"}, {attempts: 3});
await queue.addBulk("emails", [
  {name: "send-email", data: {to: "a@example.com"}},
  {name: "audit", data: {orderId: 1}, opts: {delay: 5000}}
]);
const job = await queue.getJob("emails", id);
const counts = await queue.counts("emails");   // {waiting, active, completed, failed, delayed, paused}
```

| Method | Behaviour |
|---|---|
| `add(queue, name, data?, options?)` | add one job; returns `{id, queue, name}`; `data` defaults to `{}` |
| `addBulk(queue, jobs)` | add several; uses the transport's `addBulk` when present, otherwise one `add` per entry |
| `getJob(queue, id)` | a snapshot (`state`, `attemptsMade`, `progress`, `returnvalue`, `failedReason`) or `undefined` |
| `counts(queue)` | counts per job state |
| `attach(transport, defaults?)` / `detach()` | called by the pipe; a producer before `pipeBullMQ` throws a `BullMQError` with `retryable: false` |

Options are merged as `{...defaultJobOptions, ...perJobOptions}`.

## Interceptors

A `BullMQInterceptor` wraps the handler like a resty request interceptor:

```ts
import {BullMQError, BullMQInterceptor} from "@typeix/resty-bullmq";

export const audit: BullMQInterceptor = {
  async intercept(context, next) {
    if (context.queue === "emails" && context.data?.blocked === true) {
      throw new BullMQError("blocked recipient", false);   // do not retry
    }
    return await next();
  }
};
```

The interceptor context carries `path` (`/queue`), `queue`, `jobName`, `jobId`, `attempt` and
`data`. `next()` returns the handler's value, so an interceptor may wrap or replace it. Application
interceptors from `pipeBullMQ({interceptors})` run first, then the controller's own. A throw refuses
the job; `BullMQError(message, false)` stops retries and fails the job on the current attempt.

## Errors and retries

`new BullMQError(message, retryable = true)` marks a failure. `retryable: false` is for refusals
that cannot succeed on another attempt; the real transport converts it to BullMQ's
`UnrecoverableError` so the job goes straight to failed. An error whose `name` is
`"UnrecoverableError"` is treated the same way.

`@OnJobError()` observes a job that has permanently failed: the last allowed attempt failed, or an
unrecoverable error was thrown. It runs once — not on intermediate retries — with `@JobFailure()` and
the other job parameters still available.

```ts
@BullMQController({queue: "emails"})
export class EmailsController {
  @Job("send-email")
  async send(@JobData() payload: SendEmail): Promise<void> {
    await this.mailer.send(payload);
  }

  @OnJobError()
  async failed(@JobFailure() error: Error, @JobData() payload: SendEmail): Promise<void> {
    await this.alerts.report(error, payload);
  }
}
```

A throw from the hook is logged and swallowed; it never replaces the job failure or stops the
worker.

## Operations and health

```ts
const queue = await pipeBullMQ(Application);

process.on("SIGTERM", async () => {
  await queue.stop();       // stop fetching, wait for in-flight jobs, destroy held instances, close the transport
  process.exit(0);
});
```

`pipeBullMQ` returns a `BullMQHandle`:

| Member | Meaning |
|---|---|
| `moduleInjector` | the module injector the controllers resolve from |
| `workers` | one `BullMQWorker` per queue |
| `producer` | the attached `QueueProducer` |
| `start()` | start the workers; idempotent, and a no-op after `stop()` |
| `stop()` | stop workers, wait for in-flight jobs, detach producer and disconnect the transport; idempotent |
| `health()` | a `BullMQHealthSnapshot`: `{status: "up" \| "down", queues, checkedAt}` |

Each queue entry in the snapshot has its `queue` name, `running`, `handlers` and `concurrency`.
`BullMQHealth` also exposes `ready()` as `{ready, snapshot}`. A second `pipeBullMQ` call for the same
root module logs a warning and returns the existing handle, so a duplicate mount cannot double-start
workers.

## Telemetry

When a telemetry provider is published under the `TELEMETRY` token, each job produces a span:

| Span | Kind | Attributes |
|---|---|---|
| `bullmq.process <queue>` | `internal` | `messaging.system: "bullmq"`, `messaging.destination.name`, `bullmq.job.name`, `bullmq.job.id`, `bullmq.attempt`, `typeix.bullmq.controller` |

The span wraps the interceptor chain and the handler; a thrown error is recorded and rethrown unchanged, and the span
always ends. It is a child of any active span. No provider means no spans.

## Testing with the in-memory transport

`MemoryQueueTransport` implements the client seam in-process: waiting, active, completed and failed
states, concurrency, `attempts`, `jobId` deduplication, `BullMQError` with `retryable: false`,
progress, job logs and a delayed retry backoff. Delays are not emulated as Redis timers; a retry is
scheduled after `backoff.delay` in-process. Jobs do not survive the process and it is not a Redis
emulator.

```ts
import {pipeBullMQ, MemoryQueueTransport} from "@typeix/resty-bullmq";

const transport = new MemoryQueueTransport();
const queue = await pipeBullMQ(Application, {transport, autoStart: false});
const {id} = await queue.producer.add("emails", "send-email", {to: "a@example.com"});
await queue.start();
const job = await queue.producer.getJob("emails", id);
const all = transport.jobs("emails");   // snapshots for assertions
```

Use `autoStart: false` and `start()` when a test needs to inspect the waiting state before
consumption. The transport seam is `BullMQTransport`; `BullMQJsTransport` is the only file that
loads `bullmq` and can be given a fake client through its second constructor argument.

## Project layout

```text
packages/resty-bullmq/
  src/
    decorators/     @BullMQController, @Job, @OnJobError, job parameters, configuration
    helpers/        discovery, validation, parameter resolution
    transport/      the seam, BullMQJsTransport, MemoryQueueTransport
    server/         pipeBullMQ, worker dispatch and scoping, producer, health, interceptors
```

## Exports

| Export | Kind | Purpose |
|---|---|---|
| `pipeBullMQ(Class, options?)` | function | start every queue worker, returns a `BullMQHandle` |
| `BullMQConfiguration`, `BullMQConfig`, `mergeBullMQConfiguration`, `bullmqConfigurationOf` | decorator / types | queue configuration |
| `@BullMQController`, `BullMQControllerOptions`, `BullMQScope` | decorator / types | a queue controller |
| `@Job`, `@OnJobError` | decorator | the handler and its permanent-failure hook |
| `@JobData`, `@JobName`, `@JobId`, `@JobQueue`, `@JobAttempt`, `@JobTimestamp`, `@JobContext`, `@JobFailure` | decorator | job parameters |
| `BullMQJobContext` | interface | ids, attempt, progress and logging |
| `QueueProducer`, `EnqueuedJob`, `BulkJob` | class / types | the injectable producer |
| `BullMQError` | class | a failure, with whether a retry could help |
| `QueueJobOptions` | type | BullMQ `JobsOptions` |
| `BullMQTransport`, `BullMQQueueSeam`, `BullMQWorkerSeam`, `BullMQWorkerOptions`, `BullMQProcessor`, `BullMQJob`, `BullMQJobSnapshot`, `QueueCounts` | types | the transport seam |
| `BullMQJsTransport`, `BullMQJsTransportConfig`, `BullMQJsClient` | class / types | the `bullmq` implementation |
| `MemoryQueueTransport` | class | the in-memory transport, for tests |
| `BullMQInterceptor`, `BullMQInterceptorContext`, `applyInterceptors`, `interceptorContextOf` | types / functions | per-job interceptors |
| `BullMQHealth`, `BullMQHealthSnapshot`, `BullMQQueueHealth` | class / types | worker state and readiness |
| `BullMQWorker`, `BullMQLogger`, `BullMQWorkerDependencies` | class / types | the per-queue worker |
| `getBullMQDefinitions`, `validateDefinitions`, `matchesJobName` | function | discovery and boot validation |
| `resolveArguments`, `scopeValue`, `jobValueProviders` | function | parameter resolution |
| `JOB_DATA`, `JOB_NAME`, `JOB_ID`, `JOB_QUEUE`, `JOB_ATTEMPT`, `JOB_TIMESTAMP`, `JOB_CONTEXT`, `JOB_FAILURE` | const | injector tokens |

## Limits

| Not supported in v1 | Why |
|---|---|
| repeatable/cron jobs API | schedule from a dedicated job or the application's scheduler; the worker side still handles the jobs |
| BullMQ flows and job dependencies | the handler contract is one job at a time |
| queue events, rate limiting, dynamic prioritisation | direct BullMQ API on the client, not core decorators |
| pausing/draining queues | `QueueProducer` is for enqueue/inspection; use BullMQ's admin API |
| a durable in-memory queue | `MemoryQueueTransport` is a test double, not persistence |
| a security guard bridge | queue jobs carry `data`; an interceptor or provider implements the check with the application's rules |
| data stored in Redis after completion unless configured | set `removeOnComplete`/`removeOnFail` in `defaultJobOptions` or per job |

**At-least-once is a promise with conditions.** BullMQ retries a job whose handler threw; a crash
after the side effect and before BullMQ records completion can run the handler again. Use the job id
or your own idempotency key for side effects that must happen once.

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty-bullmq
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
