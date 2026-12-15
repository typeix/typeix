# Typeix architecture analysis (verification view)

Scope: implementation observed on 2026-12-15 while building the private verification suite in
`packages/testing` (`@typeix/testing`). Source paths are relative to the repository root. Every
runtime spec and benchmark boots a real server/listener on an ephemeral loopback port and drives
it with real clients; none uses `fakeHttpServer`.

## Dependency injection

- `packages/di/src/injector/abstract-injector.ts` owns the parent chain and the provider map.
  `get()` walks up the parent chain, `set()` refuses to overwrite an immutable key, and
  `destroy()` (line 57) detaches the injector and clears its provider and child maps. It does
  not cascade destruction to children (finding L-2).
- `packages/di/src/injector/injector.ts` resolves class, value and factory providers.
  `createAndResolve(provider, providers)` resolves the explicit provider list first and then the
  target provider. `createInstance()` constructs the instance, injects decorated properties,
  stores it in the injector (line 143), and then runs interceptors and `afterConstruct`
  (line 148) — see finding L-1.
- `packages/di/src/injector/sync-injector.ts` implements the synchronous variant used by
  `useSyncInjector: true`; an async factory stores a Promise directly in that mode. The same
  store-before-hook ordering appears at lines 248-253.
- A factory's positional arguments come from `provider.providers`.
- A failed async factory leaves the token unbound, so the next resolve retries it.
- `Injector.createAndResolve` is a static convenience creating a standalone injector;
  `createAndResolveChild(parent, ...)` creates and attaches a child scope.

## Request pipeline and injector lifetime

- `packages/router/src/router.ts` `pipe()` creates a new `Injector` per HTTP request (line 348),
  binds the request/response constructors, and registers
  `response.on("finish", () => injector.destroy())` (line 349). `parseRequest()` attaches the
  route injector as parent on first match (line 324).
- `packages/resty/src/helpers/server.ts` `applyServerInjectables()` publishes the request injector
  under the `Injector` token (line 398); the route handler resolves controller providers and
  controller interceptors in that same request injector, so a controller-level provider is shared
  between the controller and its interceptors within one request.
- On a handler error without an `@OnError` route, `Router.handleRequest` re-dispatches with the
  ERROR method; the failed lookup overwrites the response status with 404 (finding R-1,
  `packages/router/src/router.ts:635` and `:641`).

## Async context

- Typeix does not use `AsyncLocalStorage` for DI. Context propagation is explicit: the request
  injector is passed as an argument to route handlers, interceptors and transport callbacks, and
  child injectors are created per scope. There is no ambient dependency lookup that could resolve
  a request-scoped provider from another request.
- Telemetry uses an internal global middleware
  (`packages/router/src/internal/global-middleware.ts`, owner restricted to `"telemetry"`) that
  runs before route matching; the `@typeix/router/internal` path is blocked by ESLint in package
  configs and the scaffolded app template.

## Modules

- `packages/modules/src/injector.ts` walks imports recursively, builds one `Injector` per module
  (child of the shared injector), rejects undecorated imports and circular module imports with the
  cycle path, and refuses to initialise the same module twice.
- Exported providers are copied into the importing module as `useValue` bindings.
  `processImportsAndExports()` appends them after the module's own providers
  (`shiftLeft(providers, exported)` at line 239), so a module provider that injects an imported
  export is constructed before the binding exists (finding M-1).
- `packages/modules/src/scope.ts` implements short-lived `ModuleScope` children with context
  providers and `runAsyncScope`, which always disposes the scope.

## Metadata

- `packages/metadata/src/metadata.ts` stores decorator metadata records by decorator identity and
  target, maintains a revision counter bumped by writes/clears, caches `getAllMetadataForTarget`
  results and returns a fresh copy per caller. Subclass scans merge inherited records; a decorator
  with the same identity on the subclass shadows the base record, a different decorator does not.
- `defineMetadata` refuses to override TypeScript metadata keys. A metadata record whose value is
  `undefined` is still materialised as a record with `args: undefined`.

## Security pipeline

- `packages/resty-security/src/guard/chain.ts` resolves CORS/CSRF first, resolves the identity
  (falling back to guest) and applies the first matching rule. Denials are returned as
  `{message, statusCode}` (401 for guest, 403 for an authenticated identity) and stop the handler.
- The identity is stored on the HTTP request injector under `IDENTITY`/`IDENTITY_CONTEXT`
  (`chain.ts:155-163`). GraphQL resolver injectors are children of the module injector, not the
  request injector, which breaks `@Guard` and `@CurrentIdentity` on resolver fields
  (findings S-3/S-4).
- `GuardChain.resolveIdentity` (`chain.ts:298-310`) does not call `isIdentityValid`, so an identity
  with a past `expiresAt` still passes (finding S-1). A throwing checker escapes the chain
  (`chain.ts:308`) and through R-1 surfaces as 404 (finding S-2).

## Transport execution scopes

| Transport | Scope unit | Source |
| --- | --- | --- |
| HTTP (resty/router) | request injector destroyed on response `finish` | `packages/router/src/router.ts:348-349` |
| GraphQL | one `RequestScope` per HTTP operation; resolver instance per operation; context per operation; scope destroyed on `finish`/`close` | `packages/resty-graphql/src/server/handler.ts:296`, `:302-303`, `src/resolvers/request-scope.ts:61` |
| WebSocket | child injector + controller per connection, destroyed on `close` | `packages/resty-ws/src/helpers/server.ts:164-165`, `:192` |
| Socket.IO | child injector + controller per connection, destroyed on `disconnect` | `packages/resty-socket-io/src/helpers/server.ts:163-164`, `:191` |
| STOMP | child injector + controller per connection, further child injector per frame; controller providers resolve in the connection injector | `packages/resty-stomp/src/helpers/server.ts:412-413`, `:446`, `:487-488` |
| Kafka | `@KafkaController` scope `partition` (default), `message` or `singleton`; controller created/destroyed on assignment/revoke | `packages/resty-kafka/src/decorators/controller.ts`, `src/server/group.ts` |
| BullMQ | `@BullMQController` scope `job` (default child injector per job), `worker` or `singleton`; concurrency per worker | `packages/resty-bullmq/src/decorators/controller.ts`, `src/server/` |
| gRPC | controller and providers built per call in a child injector | `packages/resty-grpc/src/decorators/controller.ts`, `src/helpers/binding.ts` |
| AWS Lambda | handler-driven pipeline per invocation; request injector per invocation, shared providers retained in warm container | `packages/resty-aws-lambda/src/lambda.ts` |

## Findings index

Full details are in [`findings.md`](./findings.md).

- M-1 — module provider injecting an imported exported provider fails at boot.
- L-1 — `afterConstruct` failure leaves the instance bound in the injector.
- L-2 — `Injector.destroy()` does not cascade to children.
- R-1 — unhandled handler error without `@OnError` overwrites the status with 404.
- S-1 — expired `Identity.expiresAt` is not enforced by the guard chain.
- S-2 — a throwing credential checker surfaces as 404.
- S-3 — `@Guard` on a GraphQL resolver denies even a granted identity.
- S-4 — `@CurrentIdentity()` on a GraphQL resolver parameter fails as `No provider Object`.
- A-1 — `@typeix/resty-aws-lambda` index does not export `LambdaEvent`/`LambdaContext`.

All nine findings are pinned by deterministic specs in `packages/testing/src`.
