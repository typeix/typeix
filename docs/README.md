<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# Typeix Documentation

[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

This page is the map. It explains how the packages fit together, points at the right README for every task, and
records the few concepts that cut across all of them — so you do not have to reverse engineer the layering.

Every package has its own reference: decorators, options and limitations live there, not here.

---

## How to read the docs

| If you want to… | Start here |
|---|---|
| get a server running in five minutes | [Quick start](#quick-start) |
| understand the architecture | [How the layers fit](#how-the-layers-fit) |
| look up a decorator or option | the package table in [Package reference](#package-reference) |
| add OpenAPI docs, GraphQL, websockets or lambda | [Recipes](#recipes) |
| understand decorator metadata or injector scope | [Core concepts](#core-concepts) |
| know which Node/TypeScript versions work | [Compatibility](#compatibility) |
| build, test or publish the monorepo | [Working on typeix](#working-on-typeix) |

---

## Quick start

```bash
npm i @typeix/resty
```

```ts
import {createServer} from "http";
import {Controller, GET, Inject, RootModule, pipeServer} from "@typeix/resty";

@Controller({path: "/users"})
class UsersController {
  @Inject() private service: UserService;

  @GET()
  list() {
    return this.service.all();   // objects are JSON.stringify-ed for you
  }
}

@RootModule({shared_providers: [UserService], controllers: [UsersController]})
class Application {}

const server = createServer();
await pipeServer(server, Application);
server.listen(3000);
```

That is the whole bootstrap. Everything else is additive — each extension is mounted on the same server *after*
`pipeServer`.

---

## How the layers fit

Dependencies point one way only. A package never imports something above it, which is why each one can be used on
its own without the framework.

```text
   resty        resty-ws      resty-socket-io     resty-swagger
   resty-graphql     resty-aws-lambda      cli     schematics
        │              │                       │
        └──────────────┴───────────────────────┘
                       │
                router   modules   logger
                    │        │
                    └── di ──┘
                         │
                     metadata
                         │
                      utils
```

| Layer | Responsibility |
|---|---|
| **utils** | pure helpers, zero dependencies |
| **metadata** | turns decorators into namespaced, cached metadata |
| **di** | injects values, owns the injector hierarchy |
| **modules** | builds the module graph and resolves `imports` / `exports` |
| **router** | matches a URL + method to a route definition |
| **resty** | controllers, REST decorators, interceptors, `pipeServer` |
| **extensions** | add a protocol, a document format or a cross-cutting service on top of resty |
| **tooling** | scaffolding (`cli`, `schematics`) |

The practical consequence: **anything that reads decorators** — OpenAPI generation, GraphQL schema building — is
constrained by what metadata can express. See [decorator metadata](#decorator-metadata).

---

## Package reference

### Core

| Package | What it does | Key entry points |
|---|---|---|
| [`@typeix/utils`](../packages/utils/README.md) | type predicates, `uuid`, `flatten`, `isEqual` | `isObject`, `uuid`, `flatten` |
| [`@typeix/metadata`](../packages/metadata/README.md) | decorator plumbing, cached class scans | `createClassDecorator`, `getAllMetadataForTarget`, `getMetadataVersion` |
| [`@typeix/di`](../packages/di/README.md) | dependency injection and injector hierarchy | `@Injectable`, `@Inject`, `Injector`, `SyncInjector` |
| [`@typeix/modules`](../packages/modules/README.md) | module graph, `imports` / `exports`, graph-wide `shared_providers`, bootstrap contributors | `@Module`, `ModuleInjector`, `addBootstrapContributors` |
| [`@typeix/router`](../packages/router/README.md) | http / https / http2 routing | `Router`, `RouteRule`, `RouteParser` |
| [`@typeix/logger`](../packages/logger/README.md) | Pino wrapper with `isLevelEnabled` | `Logger` |
| [`@typeix/resty`](../packages/resty/README.md) | the framework | `pipeServer`, `@Controller`, `@GET`, `@PathParam` |

### Extensions

| Package | Adds | Mount with |
|---|---|---|
| [`@typeix/resty-ws`](../packages/resty-ws/README.md) | websocket controllers, connection/event spans | `await pipeWebSocket(server, Application)` |
| [`@typeix/resty-socket-io`](../packages/resty-socket-io/README.md) | Socket.IO controllers, connection/middleware/event spans | `await pipeWebSocket(server, Application)` |
| [`@typeix/resty-swagger`](../packages/resty-swagger/README.md) | OpenAPI 3.1 document and docs UI | `await pipeSwagger(server, Application, {path: "/docs"})` |
| [`@typeix/resty-graphql`](../packages/resty-graphql/README.md) | code-first GraphQL endpoint, operation/field spans | `await pipeGraphQL(server, Application, {path: "/graphql"})` |
| [`@typeix/resty-ai`](../packages/resty-ai/README.md) | AI SDK endpoints: models, tools, streaming, AI/tool spans | `await pipeAI(server, Application)` |
| [`@typeix/resty-security`](../packages/resty-security/README.md) | identity and access rules | `@SecurityConfiguration({guards})` |
| [`@typeix/resty-caching`](../packages/resty-caching/README.md) | method level caching, Redis or in-process, cache spans | `@CachingConfiguration({stores, policies})` |
| [`@typeix/resty-observe`](../packages/resty-observe/README.md) | `@TracedRequest` / `@TracedMethod` spans and the OpenTelemetry adapter for route, AI, tool, cache and transport spans | `@ObserveConfiguration({serviceName})` |
| [`@typeix/resty-bullmq`](../packages/resty-bullmq/README.md) | BullMQ queue controllers, producer and job-scoped injectors | `await pipeBullMQ(Application)` |
| [`@typeix/resty-aws-lambda`](../packages/resty-aws-lambda/README.md) | Lambda handler for a resty app | `export const handler = lambdaServer(Application)` |

### Tooling

| Package | What it does |
|---|---|
| [`@typeix/cli`](../packages/cli/README.md) | `typeix new`, `generate`, `add`, `build`, `start` |
| [`@typeix/schematics`](../packages/schematics/README.md) | the generators behind `typeix generate` |

---

## Recipes

Each recipe is the same three lines of bootstrap plus the package's own options. Follow the link for options and
limitations.

**REST API with interactive docs**

```ts
await pipeServer(server, Application);
await pipeSwagger(server, Application, {path: "/docs", yaml: true});
// GET /docs, /docs/openapi.json, /docs/openapi.yaml
```

The document is generated from the routes `pipeServer` actually registered, so it cannot drift from the router.
See [`resty-swagger`](../packages/resty-swagger/README.md), including multi-version APIs via `includePathPrefix` and
`stripPathPrefix`.

**GraphQL endpoint next to the REST API**

```ts
await pipeServer(server, Application);
await pipeGraphQL(server, Application, {
  path: "/graphql",
  maxDepth: 8,
  maskErrors: true,
  onError: error => logger.error(error.originalError ?? error)
});
```

Resolvers are request-scoped by default and the schema is built from decorator metadata. See
[`resty-graphql`](../packages/resty-graphql/README.md) for `@ObjectType`, `@Query`, resolver scope and query limits.

**AI endpoints**

```ts
await pipeServer(server, Application);
await pipeAI(server, Application);
// POST /agent/support streams a UI message stream, POST /agent/classify returns one JSON document
```

Provider families are declared on `@AIConfiguration`, tools are request-scoped providers discovered from the module
metadata, and the routes are registered through resty's own pipeline, so the security and logging interceptors cover
them. See [`resty-ai`](../packages/resty-ai/README.md) for the provider families, `@Chat` / `@Complete`, tool approval
and error masking.

**Realtime**

```ts
await pipeServer(server, Application);
await pipeWebSocket(server, Application);   // resty-ws or resty-socket-io
```

**Protecting the docs and GraphQL endpoints**

`/docs` and `/graphql` are registered through the same pipeline as application routes, so one interceptor list covers
them:

```ts
await pipeServer(server, Application, {interceptors: [AuthInterceptor]});
await pipeSwagger(server, Application, {path: "/docs"});
await pipeGraphQL(server, Application, {path: "/graphql"});
```

Without this the documentation of a protected API would be readable by anyone. See
[`resty-swagger` interceptors](../packages/resty-swagger/README.md#interceptors-and-security) and
[`resty-graphql` interceptors](../packages/resty-graphql/README.md#interceptors-and-security).

**Identity and access rules**

```ts
@SecurityConfiguration({
  /** the shared providers are handed to the factory in declaration order */
  authenticator: (store: UsersStore, authenticator: DefaultAuthenticator) => authenticator
    .add(new LoginChecker(store, new ScryptPasswordHasher())),
  guards: guards => guards
    .match("/health", "allow()")
    .match("/docs/**", "inGrant('DEVELOPER')")
    .anyRequest("identified()")
})
@RootModule({shared_providers: [UsersStore, DefaultAuthenticator], controllers: [ArticlesController]})
class Application {}
```

`DefaultAuthenticator` is injectable, so declaring it as a shared provider is enough: the injector builds it, the
factory only registers checkers, and every module sees the same instance. Name the dependencies explicitly with
`providers` only when the order does not match.

`pipeServer(server, Application)` stays exactly as it is: the decorator publishes the chain through metadata. Rules
are first match wins, anything unmatched is denied, and an invalid rule fails at boot. See
[`resty-security`](../packages/resty-security/README.md), and its references for
[every authenticator form](../packages/resty-security/README.md#authenticator-reference),
[the rule functions](../packages/resty-security/README.md#complete-function-reference) and
[the boot-error catalogue](../packages/resty-security/README.md#error-catalogue).

**Lambda**

```ts
export const handler = lambdaServer(Application);
```

**Validation and serialization**

There is no dedicated package. Use `@typeix/metadata` to declare field metadata and read it in your own interceptor,
or validate inside the controller. See [`resty` interceptors](../packages/resty/README.md#interceptors).

**Tracing every transport**

Publish a telemetry provider once on the shared injector; every package emits spans through `TELEMETRY`
with no provider installed, spans are a no-op.

```ts
import {ObserveConfiguration} from "@typeix/resty-observe";

@ObserveConfiguration({serviceName: "orders-api"})
@RootModule({shared_providers: [], controllers: [OrdersController]})
class Application {}
```

HTTP requests get an `HTTP <METHOD> <path>` server span (including 404s and preflights), AI routes `ai.<kind> <path>`
and `tool <name>`, GraphQL `graphql.operation` / `graphql <Type>.<field>`, gRPC `grpc <service>/<method>`, Kafka
`kafka.process <topic>`, BullMQ `bullmq.process <queue>`, STOMP `stomp connection` / `stomp <COMMAND>`, Socket.IO
connection/middleware/event spans and WS connection/event spans. Caching adds `cache.read|write|drop <policy>` spans,
and `@TracedRequest` adds a span to a route handler while `@TracedMethod` adds a span to any injector-built method. Spans nest under the active parent; see each package README for its
attribute table, and [`resty-observe`](../packages/resty-observe/README.md) for the OpenTelemetry adapter.

---

## Core concepts

Six things explain most of the framework's behaviour. Each has a full section in a package README or in the root
[`README.md`](../README.md).

### Decorator metadata

`@typeix/metadata` stores metadata under `@typeix:<type>:<name>:<uuid>` keys and resolves a whole prototype chain in
one scan. The scan is cached per class and invalidated by a revision counter, so a decorator applied later is still
visible.

Two consequences drive most of the API design:

- **Interfaces, unions, generics and `import type` are erased at runtime** — they reflect as `Object`. OpenAPI and
  GraphQL therefore require explicit type thunks such as `@ApiProperty({type: () => User})` or
  `@Field(() => [Post])`.
- **Discovery enumerates own prototype keys**, so metadata for a property that was never declared cannot be found.

→ [`@typeix/metadata`](../packages/metadata/README.md)

### Request isolation

A request is a scope, not a shared singleton. The router creates a fresh child injector per HTTP request, binds the
request and response to it, and destroys it on `response.finish`. Application singletons live in `shared_providers`
or module `providers`; anything in `@Controller({providers: [...]})` is per request and shared with that request's
interceptors. There is no `AsyncLocalStorage` and no ambient lookup: the injector is propagated explicitly through
handlers, interceptors and async continuations, so concurrent requests cannot resolve each other's providers.
`destroy()` cascades to child injectors.

The same per-unit model is used by the transports: GraphQL gets a per-operation resolver scope inheriting the
request bindings, WebSocket/Socket.IO/STOMP get a child injector per connection (plus per-frame for STOMP), Kafka
uses message/partition/singleton scopes, BullMQ uses job/worker/singleton scopes, gRPC gets a child injector per
call, and Lambda creates a request injector per invocation over warm shared providers.

→ [Request isolation](../README.md#request-isolation) · [`@typeix/di`](../packages/di/README.md)

### Injector scope

Injectors form a parent/child tree. `get()` walks up to the parent, `has()` does not. The root module's injector is
created at boot and child injectors are created per request by the router, which is what makes
`@Inject() private request: IncomingMessage` legal in a controller.

Resolvers in `resty-graphql` follow the same idea with a per-request child injector, and `"singleton"` scope opts out.

→ [`@typeix/di`](../packages/di/README.md) · [`resty-graphql` scope](../packages/resty-graphql/README.md#resolver-scope)

### Module graph

`@Module({imports, providers, exports, controllers})` describes a node. Imports are initialised depth first and
initialised once, and an `export` binds the token to the *resolved instance* of the owning module. A local provider
always wins over an exported one with the same token.

Module injectors are **siblings**: every one of them is a child of a single shared injector, so a value written on one
module injector is invisible to the others. `shared_providers` — which any module may declare, not only the root — is
built once on that shared injector, which is the only place a value is visible everywhere. A package that has to build
something from the finished graph declares a bootstrap contributor (`before-graph` or `after-graph`) instead of writing
on module injectors afterwards.

→ [`@typeix/modules`](../packages/modules/README.md#shared-providers)

### Route matching

`@Controller({path})` prefixes every route in the class; route paths support `<id>` and `<id:(regex)>`. Rules are
matched by method and registration order, first match wins. `parseRequest` is asynchronous on purpose so a custom
rule can resolve dynamically.

→ [`@typeix/router`](../packages/router/README.md#matching)

### Request pipeline

Every route runs through the same handler, whether it was declared by a controller or registered by an extension
package. Interceptors wrap it in a fixed order — **application wide → controller → method** — and the first one that
returns a value short-circuits the rest, which is how a filter denies a request.

That is the hook a security layer uses, and it is why `/docs` and `/graphql` are registered through
`createRouteHandler` rather than as raw handlers: a raw handler would skip interceptors and sit outside the chain.

```ts
await pipeServer(server, Application, {interceptors: [AuthInterceptor]});
```

`ServerConfig` is published on the root module injector under `SERVER_CONFIG`, so extension packages reuse it.

Telemetry is the one server-wide middleware, and it is internal to typeix: it runs before route matching so 404s and
preflights are covered, and application code cannot register middleware of its own. Use the declarative telemetry
API (`@ObserveConfiguration`, `@TracedRequest`, `@TracedMethod`) instead. Every transport package wraps its own dispatch in
`runInTelemetrySpan`, so spans from jobs, records, RPCs, frames and socket events share the trace.

→ [`resty` interceptors](../packages/resty/README.md#interceptors) ·
[`resty` application wide interceptors](../packages/resty/README.md#application-wide-interceptors)

---

## Compatibility

| | |
|---|---|
| Node.js | `^26.0.0` — LTS only |
| TypeScript | 6.x |
| Compiler options | `experimentalDecorators: true`, `emitDecoratorMetadata: true` (framework also enables `strict`, `isolatedModules`, `useDefineForClassFields: false`) |
| Module output | `module` / `moduleResolution` `Node16`, `target` `ES2023` — CommonJS output on Node 26 |
| Versioning | single version for the whole monorepo (`lerna` fixed mode, currently `10.0.0`) |

`emitDecoratorMetadata` is not optional: constructor parameter types reach the injector only through
`design:paramtypes`.

Because every package is released together, `@typeix/*` dependencies should always be pinned to the same version.

---

## Working on typeix

```bash
npm install            # one root lockfile, npm workspaces
npm run build          # lerna run build, dependency order
npm test               # every package, in parallel
npm run test:ci        # same with a CI timeout
npx lerna exec npm run lint --parallel   # lint is per package
```

| Script | Purpose |
|---|---|
| `npm run clean` | remove `dist` everywhere |
| `npm run clean:all` | remove `dist`, lockfile, `node_modules`, coverage |
| `npm run publish:beta` | publish with the `beta` dist-tag |
| `npm run coveralls-merge` | merge per-package coverage |

Contributions: read [CONTRIBUTING.md](../CONTRIBUTING.md) first — the issue template requirements are enforced.

---

## Questions and issues

- **Documentation for a package** — the package README, linked above.
- **Bug report or feature request** — the issue list, after reading the
  [issue checklist](../CONTRIBUTING.md).
- **Usage questions** — the official Discord channel.

## License

Typeix is [MIT licensed](../LICENSE).

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
