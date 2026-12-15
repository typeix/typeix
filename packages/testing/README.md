# @typeix/testing

Private, test-only workspace package. It is marked `"private": true`, has no `build`
or `publishConfig` entry, and is therefore skipped by `lerna publish`, so nothing in
here is shipped to npm.

The package holds cross-package verification suites that must not live inside a
published package:

- `src/helpers/` — deterministic primitives (barriers, deferred promises, seeded random, HTTP helper, proto fixture).
- `src/unit/` — dependency injection, metadata, module, router, utils and logger correctness.
- `src/isolation/` — concurrent request isolation through a real resty server.
- `src/lifecycle/` — AfterConstruct, request injector destruction, error cleanup, scope teardown.
- `src/security/` — concurrent identities/tenants, guard rules, GraphQL security bridge.
- `src/graphql/` — per-operation resolver scope, context isolation, failures.
- `src/transports/` — WebSocket, Socket.IO, STOMP, Kafka, BullMQ, gRPC, AWS Lambda, Swagger, caching, observe telemetry and resty-ai tests.
- `src/stress/` — configurable concurrency stress (`STRESS_WORKLOADS=20,100,1000,5000,10000`).
- `scripts/memory-stress.js` — separate-process memory/GC workload (injector cycles + 100,000 sequential HTTP requests).
- `scripts/benchmark.js` — reproducible microbenchmarks, full real-HTTP request and GraphQL resolver benchmarks.

Current state: **23 suites, 134 specs, all passing**, covering 19 of the 20 `@typeix/*`
workspace packages (all `resty-*` packages plus `di`, `modules`, `metadata`, `router`,
`utils` and `logger`; `cli` and `schematics` remain tooling packages covered by their own
suites).

## Commands

Run from the repository root with a build already in place:

```bash
npm test                         # lerna runs every workspace, including this one
npm test --workspace @typeix/testing
npm run typecheck --workspace @typeix/testing
npm run lint --workspace @typeix/testing
npm run test:unit --workspace @typeix/testing
npm run test:isolation --workspace @typeix/testing
npm run test:transports --workspace @typeix/testing
npm run test:stress --workspace @typeix/testing
npm run stress:memory --workspace @typeix/testing
npm run benchmark --workspace @typeix/testing
```

Large stress workloads are opt-in through `STRESS_WORKLOADS`, for example
`STRESS_WORKLOADS=20,100,1000 npm run test:stress --workspace @typeix/testing`; the default
suite uses 20 and 100 so the root `npm test` stays fast. Every concurrency scenario uses at least
20 concurrent users/requests/connections.

Sibling packages resolve through their built `dist`, so run a root `npm run build`
after changing a sibling package before re-running these specs.

The required reports, architecture analysis and findings list live in `packages/testing/docs/`:
`architecture-analysis.md`, `isolation-test-report.md`, `security-test-report.md`,
`lifecycle-test-report.md`, `performance-report.md` and `findings.md`.
