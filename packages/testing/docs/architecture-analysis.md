# Typeix architecture analysis (verification view)

Scope: implementation observed on 2026-12-15 while building the private verification suite in
`packages/testing` (`@typeix/testing`), including the nine fixes applied the same day. Source paths
are relative to the repository root. Every runtime spec and benchmark boots a real
server/listener on an ephemeral loopback port and drives it with real clients; none uses
`fakeHttpServer`.

## Dependency injection

- `packages/di/src/injector/abstract-injector.ts` owns the parent chain and the provider map.
  `get()` walks up the parent chain, `set()` refuses to overwrite an immutable key,
  `override()` replaces a binding deliberately, `delete()` removes one, and `destroy()` destroys
  any tracked children recursively before detaching the injector and clearing its provider and
  child maps. `getLocalProviders()` exposes the injector's own bindings for scope bridging.
- `packages/di/src/injector/injector.ts` resolves class, value and factory providers.
  `createAndResolve(provider, providers)` resolves the explicit provider list first and then the
  target provider. `createInstance()` constructs the instance, injects decorated properties,
  stores it in the injector, and then runs interceptors and `afterConstruct`; if interceptor
  creation or a hook throws, the binding is deleted before the error is rethrown.
- `packages/di/src/injector/sync-injector.ts` implements the synchronous variant used by
  `useSyncInjector: true` with the same bind-then-unbind-on-failure ordering; an async factory
  stores a Promise directly in that mode.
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
- On a handler error, `Router.handleRequest` re-dispatches with the ERROR method to an `@OnError`
  route. A failed error-route lookup no longer overwrites the response status: the original
  error's status (500 for a plain exception, a `RouterError`'s own code otherwise) is preserved.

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
- Exported providers are copied into the importing module as `useValue` bindings, deduped and
  placed **before** the module's own providers (`shiftRight(providers, exported)`), so a module
  provider can inject an imported export at boot; where the module declares the same token itself,
  the local declaration wins.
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
- `resolveIdentity` catches credential-checker exceptions and validates the returned identity with
  `isIdentityValid`, so expired or unauthenticated identities fall back to guest.
- The identity is stored on the HTTP request injector under `IDENTITY`/`IDENTITY_CONTEXT`
  (`chain.ts:155-163`). GraphQL resolver injectors are parented to the module injector and copy
  the HTTP request injector's local bindings, so `@Guard` and `@CurrentIdentity` see the request
  identity; the GraphQL argument binder resolves any parameter decorator carrying a `token`.

## Transport execution scopes

| Transport | Scope unit | Source |
| --- | --- | --- |
| HTTP (resty/router) | request injector destroyed on response `finish` | `packages/router/src/router.ts:348-349` |
| GraphQL | one `RequestScope` per HTTP operation; resolver instance per operation; context per operation; scope destroyed on `finish`/`close`; resolver injectors copy the request injector's local bindings | `packages/resty-graphql/src/server/handler.ts`, `src/resolvers/request-scope.ts` |
| WebSocket | child injector + controller per connection, destroyed on `close` | `packages/resty-ws/src/helpers/server.ts` |
| Socket.IO | child injector + controller per connection, destroyed on `disconnect` | `packages/resty-socket-io/src/helpers/server.ts` |
| STOMP | child injector + controller per connection, further child injector per frame; controller providers resolve in the connection injector | `packages/resty-stomp/src/helpers/server.ts` |
| Kafka | `@KafkaController` scope `partition` (default), `message` or `singleton`; controller created/destroyed on assignment/revoke | `packages/resty-kafka/src/decorators/controller.ts`, `src/server/group.ts` |
| BullMQ | `@BullMQController` scope `job` (default child injector per job), `worker` or `singleton`; concurrency per worker | `packages/resty-bullmq/src/decorators/controller.ts`, `src/server/` |
| gRPC | controller and providers built per call in a child injector | `packages/resty-grpc/src/decorators/controller.ts`, `src/helpers/binding.ts` |
| AWS Lambda | handler-driven pipeline per invocation; request injector per invocation, shared providers retained in warm container; `LambdaEvent`/`LambdaContext` exported from the package root | `packages/resty-aws-lambda/src/lambda.ts`, `src/index.ts` |
| Swagger | OpenAPI endpoints registered as resty routes through `createRouteHandler`, so they run in the request pipeline | `packages/resty-swagger/src/servers/server.ts`, `src/ui/endpoints.ts` |
| Caching | transport-agnostic method interceptors; state lives on the shared `CacheHub` published by `@CachingConfiguration`, single-flight per key | `packages/resty-caching/src/hub.ts`, `src/decorators/configuration.ts` |
| Observe | `@ObserveConfiguration` publishes an `OpenTelemetryProvider` on the shared injector; `@TracedRequest`/`@TracedMethod` create child spans under the active span | `packages/resty-observe/src/telemetry.ts`, `src/traced.ts`, `src/method-traced.ts` |
| AI | `@AIConfiguration` publishes engine/registry/tool/usage services; `pipeAI` registers routes through `createRouteHandler` with a per-request tool scope | `packages/resty-ai/src/server/server.ts`, `src/server/handler.ts`, `src/decorators/configuration.ts` |

## Resolved findings

All nine verification findings from the initial run were fixed on 2026-12-15 and are pinned to the
corrected behaviour by specs in `packages/testing/src`:

- M-1 — module provider injecting an imported export.
- L-1 — unbounding a provider when `afterConstruct`/interceptor setup fails.
- L-2 — recursive `Injector.destroy()`.
- R-1 — handler error status preserved when no `@OnError` route matches.
- S-1 — expired identity rejected via `isIdentityValid`.
- S-2 — throwing credential checker treated as authentication failure (401).
- S-3 — request-scoped bindings visible to GraphQL resolver `@Guard`.
- S-4 — `@CurrentIdentity()` resolves on GraphQL resolver parameters.
- A-1 — `LambdaEvent`/`LambdaContext` exported from `@typeix/resty-aws-lambda`.

Details and source references: [`findings.md`](./findings.md).
