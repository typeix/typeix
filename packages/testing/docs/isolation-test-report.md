# Isolation and concurrency test report

Suite package: `packages/testing` (private, not published). Current state: **23 suites, 134 specs,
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
| Modules | `src/unit/modules-spec.ts` | imports/exports visibility; module provider can inject an imported exported provider; shared providers published to every module injector; conflicting shared declaration fails boot; diamond imports initialise once; circular imports report the cycle; duplicate module init refuses; scopes and `runAsyncScope` dispose |
| Metadata | `src/unit/metadata-spec.ts` | decorator records, inheritance, same-decorator shadowing, revision bump and cache invalidation, fresh scan copy, undefined record shape, reserved TS key refusal, concurrent scans (50×) |
| HTTP request isolation | `src/isolation/request-isolation-spec.ts` | 50 concurrent real HTTP requests behind a barrier keep controller providers, nested deps, tenant headers and interceptor-shared state isolated; 20 concurrent users each performing 3 sequential requests (60 requests in 3 waves) stay isolated; a failing request does not corrupt another; request injector destroyed on success and failure |
| Concurrency stress | `src/stress/concurrency-spec.ts` | configurable workloads through real HTTP (default `20,100`; waves for counts above 200), 20/100 concurrent child injectors, concurrent singleton construction (20 rounds x 20 racers), no child accumulation |
| GraphQL isolation | `src/graphql/graphql-isolation-spec.ts` | one request-scoped resolver per operation (shared across sibling fields), 40 concurrent operations with distinct tenants behind a barrier, fresh context per operation, child injector detached per operation, resolver failure isolated, sequential operations fresh, singleton resolver shared |
| Security | `src/security/security-isolation-spec.ts` | 40 concurrent authenticated identities/tenants behind a barrier, 401/403 matrix, open/wildcard/nested rules, method guards, body-before-parse denial, expired identity rejected, throwing checker answers 401 |
| GraphQL security | `src/security/graphql-security-spec.ts` | global security chain protects `/graphql`, resolver `@Guard` enforces identity/grants, `@CurrentIdentity` resolves on resolver parameters |
| WebSocket | `src/transports/ws-spec.ts` | controller/state per connection, 20 concurrent connections isolated behind a barrier, reuse within a connection, connection injector destroyed on close |
| Socket.IO | `src/transports/socket-io-spec.ts` | same matrix over `socket.io-client` with 20 concurrent connections, connection injector destroyed on disconnect |
| STOMP | `src/transports/stomp-spec.ts` | 20 concurrent connections isolated behind a barrier, per-connection state reuse/isolation, fresh controller after reconnect |
| Kafka | `src/transports/kafka-spec.ts` | `message` scope builds a fresh controller + provider per record, `partition` scope one controller per partition assignment sharing within partition, `singleton` one instance, failed record dead-lettered without stopping later records, `@OnKafkaError` invoked |
| BullMQ | `src/transports/bullmq-spec.ts` | default job scope fresh controller/provider per job with concurrency 20 behind a barrier, worker and singleton scopes reuse, retries and `@OnJobError`, later jobs continue after failure, stop shuts workers down |
| gRPC | `src/transports/grpc-spec.ts` | fresh controller/provider per call, 20 concurrent calls with distinct metadata behind a barrier, error call does not break later calls, shutdown rejects new calls |
| AWS Lambda | `src/transports/aws-lambda-spec.ts` | invocation state isolated across warm invocations, shared provider retained across warm invocations, 20 concurrent handler invocations isolated, `LambdaEvent`/`LambdaContext` imported from the package root, gateway proxy response |
| Swagger | `src/transports/swagger-spec.ts` | real server: OpenAPI JSON/YAML, UI page, application routes, `@SwaggerConfiguration`, 20 concurrent document requests, refusal before `pipeServer` |
| Caching | `src/transports/caching-spec.ts` | real server: `@Cached` hit/miss, `@CacheWrite` refresh, `@CacheDrop` eviction, provider-method caching, 20 concurrent distinct reads cached once, 20 concurrent same-key reads single-flight |
| Observe | `src/transports/observe-spec.ts` | real server: server/request/method spans recorded via `@ObserveConfiguration`, 20 concurrent requests produce isolated span sets, app works with no telemetry provider |
| AI | `src/transports/ai-spec.ts` | real server with `pipeAI`: buffered `@Complete`, streamed `@Chat`, 20 concurrent complete requests isolated by prompt, 20 concurrent streaming calls isolated and usage tracked, invalid payload 400 |
| Router | `src/unit/router-spec.ts` | direct `@typeix/router` server: dispatch, 404, 500 on handler error, 20 concurrent requests, `RouterError` codes |
| Utils | `src/unit/utils-spec.ts` | predicate/type-guard behaviour for primitives, objects, classes, equality, flatten and uuid |
| Logger | `src/unit/logger-spec.ts` | pino destination/level filtering, chainable level methods, injector registration, `verifyLoggerInProviders`, development config |

## Memory stress

`npm run stress:memory --workspace @typeix/testing` runs in its own process with `--expose-gc`
(`scripts/memory-stress.js`). It performs:

1. 5 batches × 20,000 create/destroy injector cycles plus child add/destroy loops, asserting no
   live children remain and post-GC heap growth ≤ 100 MB.
2. 100,000 sequential real HTTP requests against a listening `pipeServer` instance, logging
   heap/RSS every 20,000 requests and asserting post-GC heap growth ≤ 100 MB.

Latest run: injector-cycle heap growth `-1.16 MB` (RSS `+8.79 MB`), 100,000 requests in 4,182 ms
with heap growth `+2.86 MB` (RSS `+31.09 MB`). PASS.

## Resolved findings (see `findings.md`)

- **M-1 (medium, fixed)**: a module provider can now inject a provider exported by an imported
  module; exported bindings are placed before the importing module's own providers.
- **L-2 (medium, fixed)**: `Injector.destroy()` now destroys children recursively.

Full list and fixes: [`findings.md`](./findings.md).
