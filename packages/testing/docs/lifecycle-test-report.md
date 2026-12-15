# Lifecycle and cleanup test report

Specs: `packages/testing/src/lifecycle/lifecycle-spec.ts`,
`src/isolation/request-isolation-spec.ts` (request injector destruction cases), and transport
cleanup cases in `src/transports/*`.

## Observed lifecycle model

Typeix has no per-provider destroy callback on `Injector`: cleanup is the request/connection scope
injector being detached and its provider map cleared by `destroy()`, which now also destroys any
child injectors recursively. `IAfterConstruct` is the only provider lifecycle hook exercised
(`packages/di/src/injector/injector.ts`). The router registers
`response.on("finish", () => injector.destroy())` (`packages/router/src/router.ts:349`) for every
HTTP request. Socket transports call `injector.destroy()` on connection close/disconnect
(`packages/resty-ws/src/helpers/server.ts:192`, `packages/resty-socket-io/src/helpers/server.ts:191`,
`packages/resty-stomp/src/helpers/server.ts:446`). GraphQL destroys the per-request scope on
`finish` and `close` (`packages/resty-graphql/src/server/handler.ts:302-303`).

## Executed (all passing)

| Case | Result |
| --- | --- |
| 3 sequential requests with a controller-scoped `TrackedService` | constructed 3 times, `AfterConstruct` 3 times, each request injector cleared and detached after `finish` |
| Handler throws (with `@OnError` route) | request injector still destroyed |
| Handler throws without any `@OnError` route | response status **500** |
| Handler returns a rejected promise | request injector destroyed |
| Request interceptor throws | injector cleaned up, a concurrent/healthy request unaffected |
| Binary (`Buffer`) response completion | injector destroyed after finish |
| `AfterConstruct` throws | `createAndResolve` rejects and the token is not left bound in the injector |
| Async shared provider factory rejects at boot | `pipeServer(createServer(), FailingBoot)` rejects with the factory error |
| Parent injector destroyed while a child exists | child is destroyed recursively and detaches from its parent |
| Failed async provider factory | token not bound, next resolve retries and succeeds (`src/unit/di-spec.ts`) |
| `ModuleScope.dispose` / `runAsyncScope` | children detached, scope rejects after dispose, disposal runs when work throws (`src/unit/modules-spec.ts`) |
| WebSocket connection close | connection injector cleared (`src/transports/ws-spec.ts`) |
| Socket.IO disconnect | connection injector cleared (`src/transports/socket-io-spec.ts`) |
| STOMP close and reconnect | controller rebuilt, injector cleared |
| Kafka failed record | dead-lettered, next record processed, `@OnKafkaError` invoked |
| BullMQ failed job | retried according to attempts, `@OnJobError` invoked, later jobs continue |
| gRPC handler throw | later calls still served |
| Lambda warm invocations | invocation state isolated, shared provider retained |

## Not represented in the production API

There is no provider `OnDestroy` hook, no framework-level request cancellation path that runs
provider callbacks, and no streaming-provider destroy hook. Lifecycle verification therefore covers
scope destruction and hook invocation, not custom destroy callbacks. This is recorded as an
absence of the feature rather than a failing test.

## Resolved findings with source references

- **L-1 (medium, fixed)** `createInstance()` still binds the instance before creating interceptors
  (they resolve it from the injector), but the binding is now wrapped in try/catch: if interceptor
  creation or `afterConstruct` throws, `this.delete(provider.provide)` unbinds the instance before
  rethrowing (`packages/di/src/injector/injector.ts`, `src/injector/sync-injector.ts`).
- **L-2 (medium, fixed)** `AbstractInjector.destroy()` now destroys a snapshot of its tracked
  children before detaching and clearing its maps (`packages/di/src/injector/abstract-injector.ts`).
- **R-1 (high, fixed)** `Router.handleRequest` no longer lets a failed `@OnError` route lookup
  overwrite the status with 404; the original error's status is preserved
  (`packages/router/src/router.ts`).

Full resolved list: [`findings.md`](./findings.md).
