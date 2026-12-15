# Isolation and concurrency test report

Suite package: `packages/testing` (private, not published). Current state: **16 suites, 102 specs,
all passing** (`npm test --workspace @typeix/testing`). Every runtime test boots a real
server/listener on an ephemeral loopback port and uses real clients; no spec or benchmark uses
`fakeHttpServer`. The AWS Lambda adapter is invoked directly as a handler because Lambda has no
listening socket.

Stress workloads are configurable through `STRESS_WORKLOADS` (default `20,100`; the
`test:stress` script defaults to `20,100,1000`), for example
`STRESS_WORKLOADS=20,100,1000,5000,10000 npm run test:stress --workspace @typeix/testing`.
Every concurrency scenario uses at least 20 concurrent users/requests/connections.

## Executed suites (all passing)

| Area | Spec | Verified behaviour |
| --- | --- | --- |
| DI isolation | `src/unit/di-spec.ts` | sibling child injectors cache separately; parent shadowing; missing-provider errors; mutable/immutable keys; concurrent singleton resolution constructs once; failed async factory retries; destroy of one sibling leaves others intact; async factory resolution before dependents |
| Modules | `src/unit/modules-spec.ts` | imports/exports visibility; shared providers published to every module injector; conflicting shared declaration fails boot; diamond imports initialise once; circular imports report the cycle; duplicate module init refuses; scopes and `runAsyncScope` dispose (`M-1` pinned) |
| Metadata | `src/unit/metadata-spec.ts` | decorator records, inheritance, same-decorator shadowing, revision bump and cache invalidation, fresh scan copy, undefined record shape, reserved TS key refusal, concurrent scans (50×) |
| HTTP request isolation | `src/isolation/request-isolation-spec.ts` | 50 concurrent real HTTP requests behind a barrier keep controller providers, nested deps, tenant headers and interceptor-shared state isolated; 20 concurrent users each performing 3 sequential requests (60 requests in 3 waves) stay isolated; a failing request does not corrupt another; request injector destroyed on success and failure |
| Concurrency stress | `src/stress/concurrency-spec.ts` | configurable workloads through real HTTP (default `20,100`; waves for counts above 200), 20/100 concurrent child injectors, concurrent singleton construction (20 rounds x 20 racers), no child accumulation |
| GraphQL isolation | `src/graphql/graphql-isolation-spec.ts` | one request-scoped resolver per operation (shared across sibling fields), 40 concurrent operations with distinct tenants behind a barrier, fresh context per operation, child injector detached per operation, resolver failure isolated, sequential operations fresh, singleton resolver shared |
| Security | `src/security/security-isolation-spec.ts` | 40 concurrent authenticated identities/tenants behind a barrier, 401/403 matrix, open/wildcard/nested rules, method guards, body-before-parse denial, checker failure (`S-1`, `S-2` pinned) |
| GraphQL security | `src/security/graphql-security-spec.ts` | global security chain protects `/graphql`, resolver guard and identity access (`S-3`, `S-4` pinned) |
| WebSocket | `src/transports/ws-spec.ts` | controller/state per connection, 20 concurrent connections isolated behind a barrier, reuse within a connection, connection injector destroyed on close |
| Socket.IO | `src/transports/socket-io-spec.ts` | same matrix over `socket.io-client` with 20 concurrent connections, connection injector destroyed on disconnect |
| STOMP | `src/transports/stomp-spec.ts` | 20 concurrent connections isolated behind a barrier, per-connection state reuse/isolation, fresh controller after reconnect |
| Kafka | `src/transports/kafka-spec.ts` | `message` scope builds a fresh controller + provider per record, `partition` scope one controller per partition assignment sharing within partition, `singleton` one instance, failed record dead-lettered without stopping later records, `@OnKafkaError` invoked |
| BullMQ | `src/transports/bullmq-spec.ts` | default job scope fresh controller/provider per job with concurrency 20 behind a barrier, worker and singleton scopes reuse, retries and `@OnJobError`, later jobs continue after failure, stop shuts workers down |
| gRPC | `src/transports/grpc-spec.ts` | fresh controller/provider per call, 20 concurrent calls with distinct metadata behind a barrier, error call does not break later calls, shutdown rejects new calls |
| AWS Lambda | `src/transports/aws-lambda-spec.ts` | invocation state isolated across warm invocations, shared provider retained across warm invocations, 20 concurrent handler invocations isolated, gateway proxy response (`A-1` pinned) |

## Memory stress

`npm run stress:memory --workspace @typeix/testing` runs in its own process with `--expose-gc`
(`scripts/memory-stress.js`). It performs:

1. 5 batches × 20,000 create/destroy injector cycles plus child add/destroy loops, asserting no
   live children remain and post-GC heap growth ≤ 100 MB.
2. 100,000 sequential real HTTP requests against a listening `pipeServer` instance, logging
   heap/RSS every 20,000 requests and asserting post-GC heap growth ≤ 100 MB.

Latest run: injector-cycle heap growth `-1.16 MB` (RSS `+8.79 MB`), 100,000 requests in 4,182 ms
with heap growth `+2.86 MB` (RSS `+31.09 MB`). PASS.

## Findings

- **M-1 (medium)**: a module provider that injects a provider exported by an imported module fails
  at boot with `No provider <Name> on class <Provider>`, because exported providers are appended
  after the importing module's own providers (`packages/modules/src/injector.ts:239`).
- **L-2 (medium)**: `Injector.destroy()` (`packages/di/src/injector/abstract-injector.ts:57`) clears
  its own maps but does not detach or destroy children; children keep their own values and retain a
  broken parent link.

Full list: [`findings.md`](./findings.md).
