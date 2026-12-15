# Typeix testing deliverables

Verification suite: `packages/testing` (`@typeix/testing`, private, never published).
Current state: **23 suites, 134 specs, all passing**; lint and typecheck clean; root `npm test`
passes over 23 packages. Every concurrency scenario exercises at least 20 concurrent
users/connections/requests. All runtime tests boot a real server or listener and drive it with
real clients; no spec or benchmark uses `fakeHttpServer`. Coverage includes every `resty-*`
package (`resty`, `resty-swagger`, `resty-caching`, `resty-observe`, `resty-ai`, `resty-security`,
`resty-graphql`, `resty-ws`, `resty-socket-io`, `resty-stomp`, `resty-kafka`, `resty-bullmq`,
`resty-grpc`, `resty-aws-lambda`) plus `di`, `modules`, `metadata`, `router`, `utils` and
`logger`; only tooling packages `cli` and `schematics` stay covered by their own suites.

## Documents

| File | Contents |
| --- | --- |
| [`architecture-analysis.md`](./architecture-analysis.md) | Implementation of DI, request injectors, modules, metadata, telemetry middleware, security and each transport scope, with source paths |
| [`isolation-test-report.md`](./isolation-test-report.md) | Request/child-injector isolation, concurrency stress and every transport isolation suite |
| [`lifecycle-test-report.md`](./lifecycle-test-report.md) | `AfterConstruct`, request/connection scope destruction, error cleanup and boot failures |
| [`security-test-report.md`](./security-test-report.md) | Concurrent identity/tenant isolation, 401/403 cases, body-before-parse ordering, GraphQL security |
| [`performance-report.md`](./performance-report.md) | Benchmark table (ops/sec, p50/p95/p99) and memory-stress results |
| [`findings.md`](./findings.md) | All nine findings discovered by the suite, now fixed, with source references, fixes and the specs that pin them |

## Commands

```bash
npm test --workspace @typeix/testing
npm run test:unit --workspace @typeix/testing
npm run test:isolation --workspace @typeix/testing
npm run test:lifecycle --workspace @typeix/testing
npm run test:security --workspace @typeix/testing
npm run test:graphql --workspace @typeix/testing
npm run test:transports --workspace @typeix/testing
STRESS_WORKLOADS=20,100,1000 npm run test:stress --workspace @typeix/testing
npm run stress:memory --workspace @typeix/testing
npm run benchmark --workspace @typeix/testing
```

## Findings at a glance (all fixed on 2026-12-15)

| ID | Severity | Area | Original defect | Fix |
| --- | --- | --- | --- | --- |
| M-1 | Medium | Modules | module provider injecting an imported export failed at boot | exports bound before local providers |
| L-1 | Medium | DI lifecycle | throwing `AfterConstruct` left the instance bound | unbind on init failure |
| L-2 | Medium | DI lifecycle | `Injector.destroy()` did not cascade to children | recursive child destroy |
| R-1 | High | Router | unhandled handler error without `@OnError` answered 404 | preserve original error status |
| S-1 | Medium | Security | expired `Identity.expiresAt` accepted | `isIdentityValid` in guard chain |
| S-2 | High | Security | throwing credential checker surfaced as 404 | catch checker failure as guest |
| S-3 | High | Security / GraphQL | resolver `@Guard` denied even a granted identity | resolver injector inherits request bindings |
| S-4 | Medium | GraphQL / Security | `@CurrentIdentity()` resolver parameter failed | argument binder resolves token decorators |
| A-1 | Low | AWS Lambda | root barrel lacked `LambdaEvent` / `LambdaContext` | re-export from package index |

Detailed root cause, fix and pinning spec per item: [`findings.md`](./findings.md).
