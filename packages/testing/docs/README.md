# Typeix testing deliverables

Verification suite: `packages/testing` (`@typeix/testing`, private, never published).
Current state: **16 suites, 102 specs, all passing**; lint and typecheck clean; root `npm test`
passes over 23 packages. Every concurrency scenario exercises at least 20 concurrent
users/connections/requests. All runtime tests boot a real server or listener and drive it with
real clients; no spec or benchmark uses `fakeHttpServer`.

## Documents

| File | Contents |
| --- | --- |
| [`architecture-analysis.md`](./architecture-analysis.md) | Implementation of DI, request injectors, modules, metadata, telemetry middleware, security and each transport scope, with source paths |
| [`isolation-test-report.md`](./isolation-test-report.md) | Request/child-injector isolation, concurrency stress and every transport isolation suite |
| [`lifecycle-test-report.md`](./lifecycle-test-report.md) | `AfterConstruct`, request/connection scope destruction, error cleanup and boot failures |
| [`security-test-report.md`](./security-test-report.md) | Concurrent identity/tenant isolation, 401/403 cases, body-before-parse ordering, GraphQL security |
| [`performance-report.md`](./performance-report.md) | Benchmark table (ops/sec, p50/p95/p99) and memory-stress results |
| [`findings.md`](./findings.md) | All nine findings with severity, source references, expected vs actual, impact, suggested fix and prioritisation |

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

## Findings at a glance

| ID | Severity | Area | Summary |
| --- | --- | --- | --- |
| M-1 | Medium | Modules | module provider injecting an imported export fails at boot |
| L-1 | Medium | DI lifecycle | throwing `AfterConstruct` leaves the instance bound |
| L-2 | Medium | DI lifecycle | `Injector.destroy()` does not cascade to children |
| R-1 | High | Router | unhandled handler error without `@OnError` answers 404 |
| S-1 | Medium | Security | expired `Identity.expiresAt` is accepted |
| S-2 | High | Security | throwing credential checker surfaces as 404 |
| S-3 | High | Security / GraphQL | resolver `@Guard` denies even a granted identity |
| S-4 | Medium | GraphQL / Security | `@CurrentIdentity()` resolver parameter fails as `No provider Object` |
| A-1 | Low | AWS Lambda | root barrel lacks `LambdaEvent` / `LambdaContext` |

No production framework code was changed while producing these reports.
