<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# @typeix/resty-kafka

[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

Kafka for the resty framework, with typeix dependency injection, decorators and interceptors.

Write a controller and decorate a method with the topic it consumes. `kafkajs` owns the protocol —
connections, group membership, fetch and commit — and this package owns the integration: controllers
discovered from the module graph, **one worker per partition assignment**, commit strategies you can
reason about, and a dead-letter topic for records that cannot be handled.

## Requirements

- Node.js `^26.0.0`
- `@typeix/resty` `^9.5.0`

## Installing

```bash
npm i @typeix/resty-kafka
```

`kafkajs` comes with it. The client is behind a seam, so switching to
`@confluentinc/kafka-javascript` later is a transport choice, not a rewrite.

## Quick start

`src/orders.controller.ts`

```ts
import {KafkaBody, KafkaController, KafkaContextParam, KafkaKey, Topic} from "@typeix/resty-kafka";

export interface OrderCreated {
  id: string;
  total: number;
}

@KafkaController({groupId: "orders-worker"})
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Topic("orders.created")
  async created(@KafkaBody() order: OrderCreated, @KafkaKey() key: string): Promise<void> {
    /** the key is the idempotency key the producer chose, not a generated id */
    await this.orders.handle(order, {idempotencyKey: key});
  }
}
```

`src/main.ts`

```ts
import {RootModule} from "@typeix/resty";
import {KafkaConfiguration, pipeKafka} from "@typeix/resty-kafka";

@KafkaConfiguration({
  brokers: ["localhost:9092"],
  clientId: "orders-service",
  commit: "after-success"
})
@RootModule({
  shared_providers: [OrdersService],
  controllers: [OrdersController]
})
class Application {}

const kafka = await pipeKafka(Application);
process.on("SIGTERM", () => void kafka.stop());
```

Publish from anywhere the injector reaches:

```ts
@Injectable()
export class OrderPublisher {
  constructor(private readonly kafka: KafkaProducer) {}

  async created(order: OrderCreated): Promise<void> {
    await this.kafka.send("orders.created", order, {key: order.id});
  }
}
```

The body is encoded for you — JSON for an object, UTF-8 for a string, unchanged for a `Buffer` — and
decoded on the way back in, so a handler declares the type it expects.

## No server to mount

`pipeKafka` takes no server argument and no port, because Kafka has no inbound listener: the broker
fans out to whoever joined the group. A worker process therefore needs nothing but this call, and a
process that also serves HTTP calls `pipeServer` first — both share one module graph.

```ts
const {moduleInjector} = await pipeServer(server, Application);
const kafka = await pipeKafka(Application);          // same injector, same singletons
```

## Lifetime: one worker per partition assignment

This is the decision the package is built around. Kafka is not request/response:

| Kafka property | Consequence |
|---|---|
| records arrive in the thousands per partition | an injector per record is an allocation per record |
| partitions are **reassigned** on rebalance | controller state cannot outlive an assignment |
| one group is consumed by many instances | handlers must be idempotent, and the default commit must be at-least-once |

So the unit of isolation is the **assignment**:

| Scope | Instance lifetime | Use it when |
|---|---|---|
| `"partition"` *(default)* | created on assign, destroyed on revoke | the handler holds per-partition state — a buffer, a batch accumulator, a prepared statement |
| `"message"` | one instance per record | the handler must be perfectly isolated and throughput is not the constraint |
| `"singleton"` | one instance per process | the handler is stateless |

```ts
@KafkaController({groupId: "orders-worker", scope: "singleton"})
export class OrdersController {}
```

Because the instance dies on revoke, a rebalance cannot carry state to a partition the instance no
longer owns — the failure mode a naive "one controller for the process" design has.

### Releasing what you opened

typeix has one lifecycle hook, `IAfterConstruct`, and no destroy hook. The one place a Kafka
controller genuinely needs to release something is the end of an assignment, so this package declares
it:

```ts
import {IAfterConstruct} from "@typeix/resty";
import {IKafkaLifecycle} from "@typeix/resty-kafka";

@KafkaController({groupId: "orders-worker"})
export class OrdersController implements IAfterConstruct, IKafkaLifecycle {
  private buffer: WriteBuffer;

  afterConstruct(): void {
    this.buffer = new WriteBuffer();
  }

  async afterRevoke(): Promise<void> {
    /** runs before the injector is destroyed, on rebalance and on shutdown */
    await this.buffer.flush();
  }
}
```

A throw from `afterRevoke` is logged and the injector is still destroyed: one broken flush must not
leak every other worker.

## Delivery semantics — stated, not implied

| Concern | Default | Why |
|---|---|---|
| commit | after the handler returned | at-least-once: a crash replays rather than drops |
| retry | 3 retries, 200 ms doubling to 5 s | a transient failure recovers without a rebalance |
| after retries | republished to `<topic>.dlt`, then committed | the partition moves on and the record is kept |
| undecodable payload | straight to the dead-letter topic | the same bytes fail again |
| ordering | per partition only | related records belong under one key |
| idempotency | **the application's job** | the package provides the key and the dead letter, not a dedupe store |

`kafkajs` commits **before** the handler returns when `autoCommit` is on, which would make every
strategy above at-most-once. This package always passes `autoCommit: false` and commits explicitly.

### Commit strategies

| `commit` | Commit happens | Guarantee |
|---|---|---|
| `"after-success"` *(default)* | after each record's handler returned | at-least-once, per record |
| `"batch-end"` | once, after the whole fetched batch | at-least-once, coarser — fewer round trips |
| `"manual"` | only when the handler calls `commitOffsets()` | whatever the handler guarantees |

```ts
@Topic("orders.created", {batch: true})
async archived(@KafkaBatch() batch: KafkaBatchPayload, @KafkaContextParam() context: KafkaContext): Promise<void> {
  await this.orders.archive(batch.messages);
  await context.commitOffsets();      // honoured with commit: "manual"
}
```

A record that was dead-lettered is committed whatever the strategy: a record that fails forever would
otherwise block its partition.

## Parameters

| Decorator | Value |
|---|---|
| `@KafkaBody()` | the decoded payload — `null` for a tombstone |
| `@KafkaBatch()` | the whole fetched batch, for `{batch: true}` |
| `@KafkaMessage()` | the record as received, bytes included |
| `@KafkaKey()` | the key as a string, `undefined` when the producer sent none |
| `@KafkaHeaders()` | every header, first value winning for a repeated one |
| `@KafkaHeader(name)` | one header, `undefined` when absent |
| `@KafkaPartition()` | the partition number |
| `@KafkaOffset()` | the offset, as a string because offsets exceed 2^53 |
| `@KafkaTimestamp()` | the broker timestamp, epoch milliseconds |
| `@KafkaContextParam()` | commit, pause, resume, seek |
| `@KafkaFailure()` | the failure, inside `@OnKafkaError()` |

An undecorated parameter resolves from the **partition injector**, so a service is injected the way it
is anywhere else:

```ts
@KafkaController({groupId: "workers"})
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Topic("orders.created")
  async created(@KafkaBody() order: OrderCreated): Promise<void> {
    await this.orders.handle(order);
  }
}
```

### The context

```ts
interface KafkaContext {
  topic: string;
  partition: number;
  offset: string;
  attempt: number;                    // deliveries of this record, starts at 1
  commitOffsets(): Promise<void>;     // commit up to and including this record
  pause(partitions?: Array<number>): void;
  resume(): void;
  seek(offset: string): void;         // replay from an offset, for a repair handler
}
```

`attempt` counts **deliveries**, not retries: an in-memory retry is one delivery with several tries.

## Batch handlers

A batch handler receives one fetch response for one partition and is the only place where a batch-wide
decision makes sense — a bulk write, a flush, a manual commit:

```ts
@Topic("orders.archived", {batch: true})
async archived(@KafkaBatch() batch: KafkaBatchPayload): Promise<void> {
  await this.orders.archiveAll(batch.messages.map(item => item.value));
}
```

The two shapes are checked at boot: `@KafkaBatch()` on a single-record topic, or `@KafkaBody()` on a
batch topic, fails the process with the handler named.

## Topics and patterns

A topic is exact, `"orders.created"`, or a prefix, `"orders.*"`. Kafka has no deep wildcard in a
consumer subscription, so a pattern is expanded against the topics the broker reports at boot and the
group subscribes to the exact list.

```ts
@Topic("orders.*")            // orders.created, orders.archived, …
@Topic("order.*")             // nothing, if the topics are orders.* — the boundary is a dot
```

A pattern that matches nothing fails the boot. Subscribing to a typo would otherwise consume nothing
and look healthy.

## Retry and dead letters

```ts
@KafkaConfiguration({
  brokers: ["localhost:9092"],
  retry: {attempts: 3, backoff: {initial: 200, max: 5_000, factor: 2}},
  deadLetter: true                    // or a topic name, or false
})
```

`attempts` counts **retries after the first try**, so `3` means up to four tries and `0` means one.

A permanent failure skips the retries:

```ts
throw new KafkaError("the payload is not a known order", false);
```

After the budget is spent the record is republished to `<topic>.dlt` with its key, its original
headers, and the metadata triage needs:

| Header | Value |
|---|---|
| `kafka-dlt-original-topic` | the topic it came from |
| `kafka-dlt-original-partition` | the partition |
| `kafka-dlt-original-offset` | the offset |
| `kafka-dlt-error` | the message |
| `kafka-dlt-error-class` | the error class |
| `kafka-dlt-failed-at` | epoch milliseconds |

`deadLetter: "failures"` sends every failure to one triage topic instead. `deadLetter: false` is the
deliberate choice to **stop** instead of move aside: the batch fails, the consumer crashes, the offset
is not committed, and a restart replays the record.

### Observing failures

```ts
@OnKafkaError()
async failed(@KafkaFailure() error: Error, @KafkaMessage() record: KafkaRecord): Promise<void> {
  this.metrics.count("kafka.failed", {topic: record.topic, error: error.name});
}
```

The hook runs after the record is on its way to the dead-letter topic, so it observes rather than
intervenes. A throw from it is logged and swallowed.

## The producer

```ts
await this.kafka.send("orders.created", order, {
  key: order.id,                              // same key → same partition → order preserved
  headers: {"x-trace-id": traceId()},
  partition: 3                                // rarely: it overrides the key
});
```

| Body | Sent as |
|---|---|
| `Buffer` | unchanged |
| `string` | UTF-8 |
| `null` | a tombstone — a delete under log compaction |
| `undefined` | refused: a missing body is a bug, and a tombstone deletes the key |
| anything else | JSON |

Ordering is per partition. A key is the only lever that keeps related records together, so a record
without one has no ordering guarantee relative to anything.

The producer is one instance for the process: a Kafka producer batches across records and topics, and
one per request would defeat it.

## Interceptors

```ts
@KafkaController({
  groupId: "orders-worker",
  interceptors: [guard("may('orders:read')")]
})
export class OrdersController {}
```

An interceptor sees a context close to an http request — `path` is `/<topic>`, `method` is `"CONSUME"`,
`headers` are the record headers — and calls `next()`:

```ts
const tracing: KafkaInterceptor = {
  async intercept(context, next) {
    await runWithTrace(context.headers["x-trace-id"], next);
  }
};
```

Application-wide interceptors go through `pipeKafka(Application, {interceptors: [...]})` and run first.

## Security

`guard` reads a rule from `@typeix/resty-security`, so one rule list can cover routes and topics:

```ts
@SecurityConfiguration({
  rules: [
    {match: ["/orders.*"], rule: "may('orders:read')"},
    {match: ["/**"], rule: "identified()"}
  ]
})
@RootModule({shared_providers: [UsersStore], controllers: [OrdersController]})
class Application {}
```

```ts
@KafkaController({groupId: "orders-worker", interceptors: [guard("may('orders:read')")]})
export class OrdersController {}
```

A rule sees `path: "/orders.created"`, `method: "CONSUME"`, the record headers, and the identity
resolved from the `authorization: Bearer <token>` header by default. A denial is a `KafkaError` with
`retryable: false`, so the record goes straight to the dead-letter topic instead of burning the retry
budget.

`guardsFrom(builder)` reuses a builder you already configured, and `buildGuard(configure)` takes the
same callback `@SecurityConfiguration` does.

## Configuration

Declared once, on the root module, like the other transports:

```ts
@KafkaConfiguration({
  brokers: ["broker-1:9092", "broker-2:9092"],
  clientId: "orders-service",
  ssl: true,
  sasl: {mechanism: "scram-sha-512", username: process.env.KAFKA_USER!, password: process.env.KAFKA_PASS!},
  producer: {acks: -1, idempotent: true},
  consumer: {sessionTimeout: 30_000, heartbeatInterval: 3_000, maxBytesPerPartition: 1_048_576},
  commit: "after-success",
  retry: {attempts: 3, backoff: {initial: 200, max: 5_000, factor: 2}},
  deadLetter: true,
  deserializer: "json",
  autoStart: true
})
@RootModule({shared_providers: [], controllers: [OrdersController]})
class Application {}
```

| Option | Type | Default | Notes |
|---|---|---|---|
| `brokers` | `Array<string>` | **required** | `host:port` |
| `clientId` | `string` | – | shows in broker metrics |
| `ssl` | `boolean` | `false` | |
| `sasl` | `{mechanism, username, password}` | – | `plain`, `scram-sha-256`, `scram-sha-512` |
| `producer` | `{acks?, idempotent?, timeout?}` | – | `acks: -1` waits for all in-sync replicas |
| `consumer` | `{sessionTimeout?, heartbeatInterval?, maxBytesPerPartition?, partitionsConsumedConcurrently?}` | kafkajs defaults | |
| `commit` | `"after-success" \| "batch-end" \| "manual"` | `"after-success"` | |
| `retry` | `{attempts?, backoff?}` | 3 retries, 200→5000 ms | retries, not tries |
| `deadLetter` | `boolean \| string` | `true` | `true` → `<topic>.dlt` |
| `deserializer` | `"json" \| "buffer" \| function` | `"json"` | a throw is not retryable |
| `autoStart` | `boolean` | `true` | `false` leaves the groups stopped until `start()` |

Values are validated when the decorator is applied, so an empty broker list or a negative retry count
fails at class definition with the option named.

`pipeKafka` accepts the same keys and wins per key, plus the two that describe *this process*:

```ts
const kafka = await pipeKafka(Application, {
  transport: new MemoryBroker().transport(),   // a test, without a broker
  interceptors: [tracing],
  logger: {debug: console.log, error: console.error}
});
```

### Deserializers

| Value | Body a handler receives |
|---|---|
| `"json"` *(default)* | the parsed value, `null` for a tombstone |
| `"buffer"` | the raw `Buffer` |
| `(value, message) => unknown` | whatever you return |

A throw from a deserializer is treated as permanent — the same bytes fail again — so the record goes to
the dead-letter topic without a retry.

## Controllers and topic patterns in one group

The group is the subscription, not the controller. Several controllers that declare the same
`groupId` share one consumer, and `fromBeginning` is a group setting: if any controller of the group
declares it, the group reads each partition from the start.

Two controllers of one group cannot claim the same topic — that would consume the records twice — and
the boot fails with both names:

```
topic "orders.created" is claimed by OrdersController and ArchiveController in group "orders-worker"
```

## Health

```ts
const {status, groups} = kafka.health();
```

```json
{
  "status": "up",
  "groups": [
    {
      "groupId": "orders-worker",
      "topics": ["orders.created"],
      "running": true,
      "partitions": [
        {"topic": "orders.created", "partition": 0, "highWatermark": "9120", "handledOffset": "9114", "lag": 6}
      ]
    }
  ],
  "checkedAt": "1765200000000"
}
```

No endpoint is registered, on purpose: lag is a property of the **group**, and one process can only
speak for the partitions it owns. Scrape every instance and sum. `kafka.health().status` is the
readiness answer; the per-partition rows are the diagnosis.

## Boot errors

| Mistake | Error |
|---|---|
| no controller | `@KafkaController: no controller found …` |
| no brokers | `@KafkaConfiguration: brokers is required …` |
| pattern matches nothing | `@Topic("order.*") any on OrdersController: no topic starts with "order"` |
| two controllers, one group, one topic | `topic "orders.created" is claimed by … and … in group …` |
| `@KafkaBody()` on a batch topic | `@KafkaBody() archived on …: the topic is declared {batch: true}` |
| `@KafkaBatch()` on a single topic | `@KafkaBatch() created on …: the topic is not declared {batch: true}` |
| empty topic | `@Topic: a topic name is required` |
| malformed pattern | `@Topic("orders*"): a pattern must be an exact topic or end in ".*"` |

## Testing

The transport is a seam, and one implementation lives in memory, so a suite consumes without docker:

```ts
import {MemoryBroker, pipeKafka} from "@typeix/resty-kafka";

const broker = new MemoryBroker({partitions: 2});
broker.createTopic("orders.created");
const kafka = await pipeKafka(Application, {transport: broker.transport()});
```

`MemoryBroker` implements routing by key, offset order, group sharing and assignments. It is not a
Kafka emulator and is not part of the production path.

The real client is proven against a real broker, gated by an environment variable:

```bash
docker run -p 9092:9092 apache/kafka:latest
KAFKA_BROKERS=localhost:9092 npm test
```

## Telemetry

When a telemetry provider is published under the `TELEMETRY` token, each record or batch dispatch runs inside a span:

| Span | Kind | Attributes |
|---|---|---|
| `kafka.process <topic>` | `internal` | `messaging.system: "kafka"`, `messaging.destination.name`, `messaging.kafka.partition`, `messaging.kafka.offset`, `messaging.kafka.consumer.group`, `messaging.kafka.message.attempt`, `messaging.batch.message_count`, `typeix.kafka.controller` |

The span wraps the interceptor chain and the handler, runs again on each retry attempt, records handler errors and
ends with the dispatch. It is a child of the active HTTP or background span when one exists. No provider means no
spans.

## Operations

```ts
const kafka = await pipeKafka(Application);

process.on("SIGTERM", async () => {
  await kafka.stop();      // revoke every worker, flush the producer, leave the group
  process.exit(0);
});
```

`stop()` is idempotent. It revokes rather than abandons, so `afterRevoke` runs — a deployment that
expects its buffers flushed needs that, and a rebalance only provides it by accident.

A crashed consumer is reported through `pipeKafka`'s logger and stops fetching for its group: the
process should exit and let the platform restart it, which replays from the committed offset.

## Project layout

```text
packages/resty-kafka/
  src/
    decorators/     @KafkaController, @Topic, @OnKafkaError, parameters, configuration
    helpers/        discovery, validation, decode, retry, dead letter, parameters
    transport/      the seam, the kafkajs implementation, the in-memory broker
    server/         pipeKafka, the group and its instance lifecycle, health, interceptors
    security/       topic rules from @typeix/resty-security
```

## Exports

| Export | Kind | Purpose |
|---|---|---|
| `pipeKafka(Class, options?)` | function | join every group, returns a `KafkaHandle` |
| `KafkaConfiguration`, `KafkaConfig`, `mergeKafkaConfiguration` | decorator / types | transport configuration |
| `@KafkaController`, `KafkaControllerOptions` | decorator / type | a consumer controller |
| `@Topic`, `@OnKafkaError` | decorator | the handler and its failure hook |
| `@KafkaBody`, `@KafkaBatch`, `@KafkaMessage`, `@KafkaKey`, `@KafkaHeaders`, `@KafkaHeader`, `@KafkaPartition`, `@KafkaOffset`, `@KafkaTimestamp`, `@KafkaContextParam`, `@KafkaFailure` | decorator | parameters |
| `KafkaContext` | interface | commit, pause, resume, seek |
| `KafkaProducer`, `PublishOptions` | class / type | the injectable producer |
| `KafkaError` | class | a failure, with whether a retry could help |
| `KafkaBatchPayload`, `KafkaRecord`, `KafkaTransport`, `KafkaConsumerSeam`, `KafkaProducerSeam` | type | the transport seam |
| `KafkaJsTransport` | class | the `kafkajs` implementation |
| `MemoryBroker` | class | the in-memory transport, for tests |
| `KafkaInterceptor`, `KafkaInterceptorContext` | type | the per-record interceptor |
| `guard`, `guardsFrom`, `buildGuard`, `credentialOf`, `guardScope` | function | rules from `@typeix/resty-security` |
| `KafkaHealth`, `KafkaHealthSnapshot` | class / type | connectivity, assignments, lag |
| `IKafkaLifecycle` | interface | `afterRevoke`, called before the injector is destroyed |
| `getKafkaDefinitions`, `validateDefinitions`, `validateHandlerShape`, `expandTopics`, `matchesTopic` | function | discovery and boot validation |
| `deadLetterTopicOf`, `deadLetterHeaders`, `publishDeadLetter` | function | the dead-letter contract, for triage tooling |
| `withRetry`, `isPermanent`, `DEFAULT_RETRY` | function / const | the retry policy |
| `decode`, `deserializerOf` | function | payload decoding |

## Limits

| Not supported in v1 | Why |
|---|---|
| request/reply over Kafka | it hides a queue behind an rpc shape, and most teams should not |
| exactly-once (transactions) | needs `read_committed` consumers and a documented producer id |
| schema registry (Avro / Protobuf) | a `Deserializer` implementation, not core |
| Kafka Streams / ksqlDB | a different product |
| a dedupe store | idempotency is the application's, the package gives it the key |
| an admin UI | `health()` is data; a UI is a separate concern |

**At-least-once is a promise with conditions.** A rebalance during a batch, a crash between the
handler and the commit, or a producer retry can deliver a record twice. The package makes the window
small and the record recoverable; it cannot make a handler idempotent for you.

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty-kafka
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
