# Lifecycle and cleanup test report

Specs: `packages/testing/src/lifecycle/lifecycle-spec.ts`,
`src/isolation/request-isolation-spec.ts` (request injector destruction cases), and transport
cleanup cases in `src/transports/*`.

## Observed lifecycle model

Typeix has no per-provider destroy callback on `Injector`: cleanup is the request/connection scope
injector being detached and its provider map cleared by `destroy()`. `IAfterConstruct` is the only
provider lifecycle hook exercised (`packages/di/src/injector/injector.ts:143-155`). The router
registers `response.on("finish", () => injector.destroy())`
(`packages/router/src/router.ts:349`) for every HTTP request. Socket transports call
`injector.destroy()` on connection close/disconnect
(`packages/resty-ws/src/helpers/server.ts:192`, `packages/resty-socket-io/src/helpers/server.ts:191`,
`packages/resty-stomp/src/helpers/server.ts:446`). GraphQL destroys the per-request scope on
`finish` and `close` (`packages/resty-graphql/src/server/handler.ts:302-303`).

## Executed (all passing; findings pinned)

| Case | Result |
| --- | --- |
| 3 sequential requests with a controller-scoped `TrackedService` | constructed 3 times, `AfterConstruct` 3 times, each request injector cleared and detached after `finish` |
| Handler throws (with `@OnError` route) | request injector still destroyed |
| Handler throws without any `@OnError` route | response status **404** — finding R-1 |
| Handler returns a rejected promise | request injector destroyed |
| Request interceptor throws | injector cleaned up, a concurrent/healthy request unaffected |
| Binary (`Buffer`) response completion | injector destroyed after finish |
| `AfterConstruct` throws | `createAndResolve` rejects, but the instance stays bound in the injector — finding L-1 |
| Async shared provider factory rejects at boot | `pipeServer(createServer(), FailingBoot)` rejects with the factory error |
| Parent injector destroyed while a child exists | child keeps its own values, parent providers gone — finding L-2 |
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

## Findings with source references

- **L-1 (medium)** `createInstance()` binds `this.set(provider.provide, instance)` at
  `packages/di/src/injector/injector.ts:143` before running `afterConstruct` (line 148) and
  interceptors. If `afterConstruct` throws, `createAndResolve` rejects but `injector.has()` is true
  and the half-initialised instance is returned by later `get()` calls. The sync injector has the
  same order at `src/injector/sync-injector.ts:248-253`.
- **L-2 (medium)** `AbstractInjector.destroy()` (`packages/di/src/injector/abstract-injector.ts:57`)
  clears its own maps but does not destroy or detach children; a child outlives its parent with a
  parent that no longer holds providers.
- **R-1 (high)** `Router.handleRequest` (`packages/router/src/router.ts:641`) re-dispatches an
  unhandled handler error with the ERROR method. With no `@OnError` route the second
  `parseRequest` throws a 404 and `response.statusCode = e.getCode()` (`router.ts:635`) overwrites
  the status, so application exceptions surface as 404 rather than 500.

Full findings and prioritised fixes: [`findings.md`](./findings.md).
