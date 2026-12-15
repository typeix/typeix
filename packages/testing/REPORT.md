Task: Comprehensive Typeix Dependency Injection, Concurrency, Isolation and Lifecycle Test Suite

You are a senior TypeScript runtime engineer, framework architect and software reliability engineer.

Your task is to deeply inspect the entire Typeix repository and implement a comprehensive automated test suite focused on dependency injection correctness, request isolation, concurrency safety, lifecycle management, memory safety and transport-level execution isolation.

Repository: https://github.com/typeix/typeix

Work directly against the existing source code and tests.

1. Initial repository investigation

Before writing tests:

Inspect every package under packages/.
Identify the dependency injection implementation.
Identify injector creation and destruction mechanisms.
Understand parent/child injector relationships.
Identify provider registration, resolution and caching.
Understand singleton and request-scoped provider semantics.
Understand mutable provider behavior and immutable provider defaults.
Inspect async provider resolution.
Inspect metadata caching and invalidation.
Inspect module imports, exports and shared providers.
Inspect interceptor execution and error handling.
Inspect transport integrations and their injector lifecycle.

Create an architecture document:

packages/testing/docs/architecture-analysis.md

Document the actual implementation, including relevant source file paths and line references.

Do not modify production code unless a test demonstrates an actual defect.

2. Request isolation tests

Typeix creates an independent injector for each request. Treat this as a core architectural invariant.

Implement tests proving that concurrent requests never share request-scoped instances.

Test:

Two concurrent requests receive different controller instances.
Two concurrent requests receive different request-scoped service instances.
Two concurrent requests receive different request-context instances.
Request-specific mutable state never leaks between requests.
Request-specific identity never leaks between requests.
Tenant identifiers never leak between requests.
Authorization grants never leak between requests.
Nested request-scoped dependencies remain isolated.
Multiple controllers within one request resolve the expected shared request-scoped dependencies according to Typeix semantics.
Multiple resolutions within the same injector follow the documented caching behavior.
Destroying one request injector does not affect another request.
A failed request does not corrupt another request's injector.

Use unique request identifiers and random tenant/user identifiers.

Do not rely only on sequential tests. Execute requests concurrently.

3. High-concurrency stress tests

Create stress tests with configurable concurrency and iteration counts.

Suggested configurations:

10 concurrent requests.
100 concurrent requests.
1,000 concurrent requests.
5,000 concurrent requests.
10,000 concurrent requests where practical.

For each request:

Create or trigger a real Typeix request.
Resolve several dependencies.
Mutate request-scoped state.
Resolve nested dependencies.
Perform asynchronous operations.
Validate that all dependencies belong to the correct request.
Complete the request.
Verify lifecycle cleanup.

Detect:

Shared request-scoped instances.
Cross-request state contamination.
Incorrect provider caching.
Race conditions.
Duplicate singleton construction.
Duplicate request-scoped construction within the same scope.
Deadlocks.
Unhandled promise rejections.
Unreleased resources.

Use deterministic barriers and synchronization primitives to force overlapping execution rather than relying on timing alone.

4. Dependency injection correctness

Test the injector independently of HTTP.

Cover:

Provider resolution
Class providers.
Factory providers.
Value providers.
Async providers.
Nested dependencies.
Optional dependencies.
Circular dependencies.
Missing providers.
Duplicate registrations.
Inherited providers.
Shared providers.
Mutable providers.
Injector hierarchy
Parent injector resolution.
Child injector resolution.
Provider shadowing.
Provider visibility.
Correct instance ownership.
Correct scope boundaries.
Destruction of child injectors.
Parent injector survival after child destruction.
Instance caching
Same provider resolved twice in one injector.
Same provider resolved from two different request injectors.
Singleton provider resolved concurrently.
Async singleton provider resolved concurrently.
Failed async provider initialization.
Retry behavior after initialization failure.

Verify the exact semantics from source code instead of assuming conventional DI behavior.

5. Lifecycle and cleanup tests

This is a critical part of the suite.

Verify that request-scoped dependencies are correctly destroyed when execution ends.

Test:

Successful request completion.
Controller exceptions.
Service exceptions.
Rejected promises.
Async provider initialization failures.
Request cancellation.
Client disconnect.
Timeout.
Interceptor failure.
Authorization rejection.
Validation rejection.
Streaming response completion.
Streaming response cancellation.
GraphQL execution errors.
WebSocket disconnect.
gRPC call cancellation.
BullMQ job failure.

For providers with lifecycle hooks, verify:

Initialization occurs exactly as documented.
Destruction occurs exactly as documented.
Destruction happens once.
Destruction order is correct.
Errors during destruction do not prevent other cleanup.
Partial initialization does not leak resources.

Use instrumented providers that count initialization, resolution and destruction.

6. Async context and concurrency safety

Investigate whether Typeix relies on explicit injector propagation, AsyncLocalStorage or another mechanism.

Test:

Promise chains.
Nested asynchronous operations.
Promise.all.
Promise.race.
setTimeout.
setImmediate.
EventEmitter callbacks.
Async iterators.
Streaming operations.
Concurrent database-like operations.
Rejected asynchronous operations.

Ensure that asynchronous execution never accidentally resolves dependencies from another request.

Do not introduce AsyncLocalStorage into tests unless the implementation actually uses it.

Test the actual Typeix execution-context mechanism.

7. Singleton safety

Typeix supports application-level providers.

Verify the distinction between shared application-level dependencies and request-specific dependencies.

Test:

Singleton instances are shared where expected.
Request-scoped instances are not shared.
Singleton dependencies do not unexpectedly capture request-scoped instances.
Request-specific references cannot be retained through unsafe scope resolution.
Concurrent singleton initialization is safe.
Singleton mutable state behaves according to its documented contract.

If the framework intentionally allows a singleton to retain a request-scoped dependency, document the behavior and test its implications.

Do not impose NestJS scope-bubbling semantics on Typeix.

8. Module system tests

Inspect @typeix/modules.

Test:

Module imports.
Module exports.
Provider visibility.
Shared providers.
Multiple modules importing the same shared provider.
Module initialization ordering.
Circular module dependencies.
Deep module hierarchies.
Duplicate module registration.
Injector ownership.
Module destruction.
Application shutdown.

Run concurrency tests when modules or providers are initialized asynchronously.

9. Metadata and decorator tests

Inspect @typeix/metadata.

Test:

Decorator metadata registration.
Inherited metadata.
Overridden metadata.
Multiple decorators.
Metadata cache hits.
Cache invalidation.
Revision counter behavior.
Dynamic decorator application.
Concurrent metadata access.
Repeated class scanning.

Ensure cached metadata never becomes stale.

Benchmark cold and warm metadata access.

10. Security isolation tests

Inspect @typeix/resty-security.

Create realistic security tests.

Test:

Concurrent users with different identities.
Concurrent tenants with different grants.
Identity isolation.
Authentication failure.
Authorization failure.
Unmatched security rules.
Deny-by-default behavior.
Explicit allow rules.
Rule precedence.
Wildcard matching.
Nested routes.
Controller-level guards.
Method-level guards.
Missing credentials.
Invalid credentials.
Expired credentials.
Malformed credentials.
Authentication checker failures.

Verify that authentication and authorization happen before body parsing wherever the documented execution pipeline promises this.

Verify that no transport can accidentally bypass the global security mechanism.

Test REST, GraphQL and other supported transports independently.

11. GraphQL isolation tests

Inspect @typeix/resty-graphql.

GraphQL is particularly important because one HTTP request can execute many resolvers.

Verify:

One request injector is used according to the documented GraphQL lifecycle.
Resolvers within one operation receive the expected shared request-scoped dependencies.
Concurrent GraphQL operations receive independent request-scoped dependencies.
DataLoaders are isolated per request.
Identity and tenant context are isolated.
Nested resolvers cannot access another request's context.
Resolver exceptions trigger cleanup.
Partial GraphQL errors do not corrupt other operations.
Multiple queries execute concurrently without context contamination.
Schema initialization is not unnecessarily repeated per request.

Also investigate subscriptions separately because their lifetime may differ from ordinary HTTP requests.

12. Other transport integrations

Inspect each implemented transport and test its actual execution scope.

WebSockets and Socket.IO
Connection-specific dependencies.
Message-specific dependencies.
Identity isolation.
Concurrent messages.
Disconnect cleanup.
Reconnection behavior.
gRPC
Call-scoped injectors.
Concurrent RPC calls.
Cancellation.
Error cleanup.
Streaming RPC lifecycle.
Kafka
Message processing isolation.
Concurrent consumers.
Partition-related execution semantics.
Failed message handling.
Consumer shutdown.
BullMQ
Job-scoped dependencies.
Concurrent jobs.
Retries.
Failed jobs.
Job cancellation where supported.
Cleanup after completion.
AWS Lambda
Warm-container reuse.
Concurrent invocation behavior where supported by the runtime.
Request state isolation across sequential invocations.
No accidental retention of invocation-scoped state in application singletons.

Do not assume that every transport has identical lifecycle semantics.

13. Memory leak and garbage collection tests

Implement long-running stress tests.

Suggested workload:

100,000 sequential requests.
10,000 concurrent requests where practical.
Repeated creation and destruction of injectors.
Providers that allocate buffers and other disposable resources.
Repeated exceptions and cancellations.

Measure:

Heap usage.
RSS.
External memory.
Number of active injectors.
Number of active request-scoped providers.
Number of unresolved cleanup operations.
Event listener counts.
Open handles where observable.

Use WeakRef and FinalizationRegistry only as supplementary diagnostics.

Do not make correctness tests depend on nondeterministic garbage collection timing.

Run memory tests in a separate process to avoid contaminating the normal test suite.

14. Performance benchmarks

Create reproducible benchmarks for:

Injector creation.
Injector destruction.
Provider registration.
Provider resolution.
Nested dependency resolution.
Async provider resolution.
Singleton resolution.
Request-scoped provider resolution.
Metadata scanning.
Metadata cache hits.
Controller creation.
Full request execution.
GraphQL resolver execution.

Record:

Operations per second.
p50 latency.
p95 latency.
p99 latency.
Heap allocation.
RSS.
GC frequency.

Separate microbenchmarks from end-to-end benchmarks.

Do not compare Typeix against NestJS or Hono unless equivalent functionality and execution semantics are implemented.

15. Test implementation requirements

Follow the repository's existing:

Test framework.
Naming conventions.
TypeScript configuration.
Build system.
Package boundaries.
Linting rules.

Prefer deterministic tests over flaky timing-based tests.

Use barriers, deferred promises and explicit synchronization.

Use seeded random inputs so failures are reproducible.

Every stress test must have a configurable workload.

Keep ordinary CI tests reasonably fast.

Put expensive stress and memory tests in a separate test suite.

Add npm/pnpm scripts consistent with the existing repository.

Suggested test groups:

unit:di
integration:isolation
stress:concurrency
integration:lifecycle
integration:security
integration:graphql
integration:transports
stress:memory
benchmark:di

Adapt these names to the actual repository conventions.

16. Failure reporting

When a test reveals a defect:

Reproduce it with a deterministic test.
Record the affected package.
Identify the exact source location.
Explain the expected behavior.
Explain the actual behavior.
Explain the impact.
Suggest a minimal fix.
Do not silently modify production behavior.

Classify findings:

Critical: cross-request data leakage, authentication bypass, privilege escalation.
High: broken cleanup, resource leaks, concurrency corruption.
Medium: incorrect provider resolution or lifecycle semantics.
Low: performance inefficiencies and non-critical inconsistencies.

Distinguish confirmed vulnerabilities from theoretical concerns.

17. Deliverables

Produce:

packages/testing/docs/architecture-analysis.md
packages/testing/docs/isolation-test-report.md
packages/testing/docs/security-test-report.md
packages/testing/docs/lifecycle-test-report.md
packages/testing/docs/performance-report.md

New automated tests across the relevant packages.
Reproducible stress-test scripts.
Benchmark scripts.
A list of discovered bugs with source references.
A prioritized list of recommended improvements.
18. Important instructions
    Do not merely generate test files. Execute them.
    Do not claim a test passes unless it was actually executed.
    Do not claim a package was audited unless its implementation was inspected.
    Do not invent framework behavior.
    Do not weaken existing tests.
    Do not change production code just to make tests pass.
    Preserve Typeix's existing architectural philosophy.
    Do not copy NestJS architectural assumptions into Typeix.
    Prefer tests that prove invariants over tests that simply exercise code paths.
    Clearly distinguish verified behavior, documented behavior and assumptions.

Start by mapping the repository and understanding its actual dependency injection and transport lifecycle implementations.

Then implement the tests incrementally, run them, and report the results.

The primary objective is to establish whether Typeix guarantees correct isolation, predictable lifecycle management, concurrency safety and efficient execution across all supported transports.
