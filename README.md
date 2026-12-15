<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# @typeix
[![lerna](https://img.shields.io/badge/maintained%20with-lerna-cc00ff.svg)](https://lerna.js.org/)
[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

## Description
Typeix is a set of tools for building efficient, scalable <a href="http://nodejs.org" target="_blank">Node.js</a> server-side applications. 
It uses modern <a href="http://www.typescriptlang.org" target="_blank">TypeScript</a> and combines elements of OOP, 
Functional Programming and Reactive Programming.

<p>
Typeix uses <a href="https://github.com/typeix/typeix/tree/main/packages/router" target="_blank">@typeix/router</a> as a lightweight server, but also, provides compatibility with a wide range of other libraries, 
allowing for easy use of the myriad third-party plugins which are available.
</p>


## Requirements

| | |
|---|---|
| Node.js | `^26.0.0` (LTS only) |
| TypeScript | 6.x, with `experimentalDecorators` and `emitDecoratorMetadata` enabled |
| Module system | `module` and `moduleResolution` `Node16`, `target` `ES2023` (CommonJS output on Node 26) |
| Framework build | `strict`, `isolatedModules`, `useDefineForClassFields: false`, `importHelpers` with `tslib` |

Decorator metadata is what makes the framework work, so `emitDecoratorMetadata` is required, not optional. Since
Typeix 10 the packages are built with the strict TypeScript 6 configuration above and split type-only exports and
imports with `export type` / `import type`, so a consumer build with `isolatedModules` enabled stays compatible.
See [Testing deliverables](docs/testing/README.md) for the verification suite, the nine defects fixed in 10.0.0 and
the behaviour changes recorded in [findings](docs/testing/findings.md).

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
    return this.service.all();
  }
}

@RootModule({shared_providers: [UserService], controllers: [UsersController]})
class Application {}

async function bootstrap() {
  const server = createServer();
  await pipeServer(server, Application);
  server.listen(3000);
}

bootstrap();
```

Feature packages are mounted the same way, after `pipeServer`:

```ts
await pipeServer(server, Application);
await pipeGraphQL(server, Application, {path: "/graphql"});   // @typeix/resty-graphql
await pipeSwagger(server, Application, {path: "/docs"});      // @typeix/resty-swagger
await pipeWebSocket(server, Application);                     // @typeix/resty-ws
```

## How the packages fit together

The dependency graph is strict — every package only depends on the layer below it, which is why each one can be used
on its own.

```text
      resty           resty-ws        resty-socket-io
      resty-swagger   resty-graphql   resty-aws-lambda     cli   schematics
      resty-ai        resty-observe   resty-caching
           │               │                 │
           └───────────────┴─────────────────┘
                        router   modules   logger
                             │        │
                             └───── di ┘
                                   │
                                metadata
                                   │
                                 utils
```

| Package | What it gives you |
|---|---|
| [`@typeix/utils`](packages/utils) | Type predicates, `uuid`, `flatten`, `isEqual`. Zero dependencies. |
| [`@typeix/metadata`](packages/metadata) | Decorator plumbing with namespaced keys, plus a cached, revision-validated scan of a class. |
| [`@typeix/di`](packages/di) | Dependency injection: `@Injectable`, `@Inject`, injector hierarchy, interceptors. |
| [`@typeix/modules`](packages/modules) | `@Module` / imports / exports, graph-wide `shared_providers`, bootstrap contributors, scoped execution outside a request. |
| [`@typeix/router`](packages/router) | http / https / http2 routing with `<param>` captures, per-route error handlers, web `Response` streaming and telemetry hooks. |
| [`@typeix/logger`](packages/logger) | Pino wrapper with `debug` / `info` / … methods and `isLevelEnabled`. |
| [`@typeix/resty`](packages/resty) | The framework itself: controllers, REST and Standard Schema decorators, interceptors, `pipeServer`, protocol route registry. |
| [`@typeix/resty-ws`](packages/resty-ws) | WebSocket controllers (`@WebSocketController`) on the same injector, with connection/event spans. |
| [`@typeix/resty-socket-io`](packages/resty-socket-io) | Socket.IO adapter for resty, with connection/middleware/event spans. |
| [`@typeix/resty-swagger`](packages/resty-swagger) | OpenAPI 3.1 document generation and a docs UI, from live REST and protocol routes. |
| [`@typeix/resty-graphql`](packages/resty-graphql) | Code-first GraphQL schema, `pipeGraphQL`, resolver scoping, query limits, operation/field spans. |
| [`@typeix/resty-ai`](packages/resty-ai) | AI SDK endpoints: models, tools, streaming, AI route descriptors and spans. |
| [`@typeix/resty-security`](packages/resty-security) | Identity, grants, a declarative rule chain, `@Guard`. |
| [`@typeix/resty-caching`](packages/resty-caching) | Declarative caching as method interceptors, Redis or in-process, with cache spans. |
| [`@typeix/resty-observe`](packages/resty-observe) | `@TracedRequest` / `@TracedMethod` spans and the OpenTelemetry adapter for route, AI, tool, cache and transport spans. |
| [`@typeix/resty-bullmq`](packages/resty-bullmq) | BullMQ queue controllers, producer, per-job injector scope and job spans. |
| [`@typeix/resty-aws-lambda`](packages/resty-aws-lambda) | Runs a resty application as a Lambda handler. |
| [`@typeix/cli`](packages/cli) | Scaffolding and project maintenance. |
| [`@typeix/schematics`](packages/schematics) | Angular-style generators used by the CLI. |

## Request isolation

Request isolation is Typeix's core architectural guarantee: **a request is a scope, not a shared singleton**. The
router creates a fresh child `Injector` for every incoming HTTP request, binds the request/response objects to it,
and destroys the whole scope when the response finishes. The module graph is built once at boot; anything
request-specific lives in that child injector and never crosses requests.

```ts
@Injectable()
class RequestState {
  tenant = "";
}

@Controller({path: "/orders", providers: [RequestState]})
class OrdersController {
  @Inject() private state: RequestState;
  @Inject() private request: IncomingMessage;

  @GET()
  list() {
    this.state.tenant = String(this.request.headers["x-tenant"] ?? "");
    return {tenant: this.state.tenant};   // visible only to this request
  }
}
```

- **Application singletons** are declared in `shared_providers` or as module `providers`; they are built once at boot
  and shared by every request.
- **Request-scoped providers** are declared in `@Controller({providers: [...]})`; the controller instance and its
  providers are created per request from the request child injector and shared with that request's interceptors.
- **Request-bound values** such as `IncomingMessage`, `ServerResponse`, `@ResolvedRoute()` and `@CurrentIdentity()`
  resolve from the same request injector.
- **Destruction is recursive**: destroying the request scope releases every child injector it created.
- **No `AsyncLocalStorage` and no ambient lookup.** The injector is propagated explicitly through handlers,
  interceptors and async continuations, so a `Promise.all` fan-out inside one request resolves only that request's
  providers.

The same scope-per-unit model applies to every transport:

| Transport | Isolation unit | Lifetime |
| --- | --- | --- |
| HTTP (`resty` / `router`) | child injector per request | destroyed on `response.finish` |
| GraphQL (`resty-graphql`) | resolver instance and child injector per operation, inheriting the request bindings | destroyed on `finish`/`close` |
| WebSocket (`resty-ws`), Socket.IO (`resty-socket-io`) | controller and child injector per connection | destroyed on close/disconnect |
| STOMP (`resty-stomp`) | child injector per connection, another per frame | destroyed on disconnect |
| Kafka (`resty-kafka`) | `scope: "partition"` (default), `"message"` or `"singleton"` | controller created/destroyed on partition assignment/revoke |
| BullMQ (`resty-bullmq`) | `scope: "job"` (default child injector per job), `"worker"`, `"singleton"` | destroyed when the job finishes |
| gRPC (`resty-grpc`) | controller and child injector per call | destroyed when the call ends |
| AWS Lambda (`resty-aws-lambda`) | request injector per invocation; shared providers retained in a warm container | per invocation |

## Security

Security is built on the same request scope. `@SecurityConfiguration` on the root module declares an authenticator
and an ordered list of rules; the generated `GuardChain` runs as an application-wide request interceptor, before
controller/method interceptors and before `@Body()` decoding, and returns `{message, statusCode}` on a denial without
calling the handler. Because `/docs`, `/graphql` and AI routes are registered through the same pipeline, one
configuration protects them all.

```ts
@SecurityConfiguration({
  authenticator: (store: UsersStore, authenticator: DefaultAuthenticator) => authenticator
    .add(new LoginChecker(store, new ScryptPasswordHasher())),
  guards: guards => guards
    .match("/health", "allow()")
    .match("/docs/**", "inGrant('DEVELOPER')")
    .match("/articles", "may('article:write')", ["POST"])
    .anyRequest("identified()")
})
@RootModule({shared_providers: [UsersStore, DefaultAuthenticator], controllers: [ArticlesController]})
class Application {}
```

```ts
@Controller({path: "/articles"})
class ArticlesController {
  @GET("/me")
  me(@CurrentIdentity() who: Identity) {
    return {name: who.name};
  }

  @DELETE("/<id>")
  @Guard("inGrant('EDITOR')")
  remove(@PathParam("id") id: string) {
    return {removed: id};
  }
}
```

- **Identity is per request.** The chain resolves the credential with `DefaultAuthenticator` (first supporting
  checker wins: `TokenChecker`, `LoginChecker`, `JwtTokenChecker`, or your own), validates it with
  `isIdentityValid` (expired identities are rejected), and stores it on the request injector under `IDENTITY` and
  `IDENTITY_CONTEXT`. Nothing is held in a process-wide variable. A failed or throwing checker falls back to the
  guest identity.
- **Rules are first-match-wins and deny by default.** An anonymous caller receives `401`, an identified caller
  `403`. Rules can read `identity`, `header('…')`, `query('…')`, `path`, `method` and route `#params`; malformed
  rules fail at boot.
- **`@Guard` / `@GuardResult`** attach a rule to a method; `@Open()` is shorthand for `allow()`. GraphQL resolver
  injectors inherit the request bindings, so `@Guard` and `@CurrentIdentity()` work on resolver methods and
  parameters the same way as on controllers.
- **CORS and CSRF** are configured on `@SecurityConfiguration({cors, csrf})`; CORS preflight rules are registered on
  the router itself so `OPTIONS` requests are answered before the strict method match.
- **No decorator needed?** Publish the chain explicitly with
  `pipeServer(server, Application, {interceptors: [{provide: GuardChain, useValue: chain}]})`.

See [`@typeix/resty-security`](packages/resty-security) for the full rule reference, authenticator forms and
boot-error catalogue.

## Decorator metadata in one paragraph

`@typeix/metadata` stores everything as `@typeix:<type>:<name>:<uuid>` keys on the class or member and can resolve the
whole prototype chain at once. The scan is cached per class and invalidated by a revision counter, so a decorator
applied after a scan is still visible. Two consequences worth knowing up front:

- **Interfaces, unions, generics and `import type` are erased at runtime.** They reflect as `Object`. Anyplace that
  needs them (OpenAPI schemas, GraphQL field types) requires an explicit type thunk.
- **Discovery enumerates own prototype keys.** Metadata written for a property that was never declared cannot be found.

## Development

```bash
npm install          # installs every workspace, one root lockfile
npm run build        # lerna run build, topological order
npm test             # lerna exec npm test --parallel, all packages
npm run test:ci      # same, with a CI timeout
```

Lint runs per package (there is no root `lint` script):

```bash
npx lerna exec npm run lint --parallel
```

Root scripts: `clean`, `clean:all`, `publish:beta`, `publish:rc`, `coveralls-merge`.

## Philosophy
<p>
In 2016 when I was Head of Engineering at <a href="https://global-savings-group.com" target="_blank">GSG</a> I had team of 20+ engineers working on
backoffice Angular UI application, I wanted to utilize same resources to do fullstack node.js development by creating 
more familiar development environment and therefore I've created Typeix.

Typeix has unique features like request interceptors, method interceptors, application wide interceptors, extensive dependency injection with custom decorators, global and local error routing handlers,
aws lambda adapter, (gcp & azure will be added).

</p>

## Core Packages

Every package ships its own README with the API reference, options and limitations:

* [`@typeix/utils`](packages/utils) — type predicates, `uuid`, `flatten`, `isEqual`
* [`@typeix/metadata`](packages/metadata) — decorator metadata, cached scans, invalidation
* [`@typeix/di`](packages/di) — dependency injection, injector hierarchy, interceptors
* [`@typeix/modules`](packages/modules) — module graph, imports and exports
* [`@typeix/router`](packages/router) — http / https / http2 routing
* [`@typeix/logger`](packages/logger) — Pino wrapper
* [`@typeix/resty`](packages/resty) — the framework, controllers and REST decorators
* [`@typeix/resty-ws`](packages/resty-ws) — websocket support for resty
* [`@typeix/resty-socket-io`](packages/resty-socket-io) — socket.io support for resty
* [`@typeix/resty-swagger`](packages/resty-swagger) — openapi / swagger support for resty
* [`@typeix/resty-graphql`](packages/resty-graphql) — graphql support for resty
* [`@typeix/resty-ai`](packages/resty-ai) — AI SDK endpoints, tools and streaming for resty
* [`@typeix/resty-security`](packages/resty-security) — identity and access control for resty
* [`@typeix/resty-caching`](packages/resty-caching) — method level caching on Redis or in-process
* [`@typeix/resty-observe`](packages/resty-observe) — `@TracedRequest` / `@TracedMethod` annotations and OpenTelemetry tracing for resty routes and AI calls
* [`@typeix/resty-grpc`](packages/resty-grpc) — gRPC services from a `.proto`, one injector per call
* [`@typeix/resty-kafka`](packages/resty-kafka) — Kafka consumers and producer, one worker per partition
* [`@typeix/resty-bullmq`](packages/resty-bullmq) — BullMQ queue workers, producer and job-scoped injectors
* [`@typeix/resty-aws-lambda`](packages/resty-aws-lambda) — aws lambda adapter
* [`@typeix/cli`](packages/cli) — command line tools
* [`@typeix/schematics`](packages/schematics) — generators used by the cli

## Documentation

Start with the **[documentation map](docs/README.md)** — it explains how the layers fit, routes every task to the
right package, and covers the concepts shared by all of them.

| Topic | Where |
|---|---|
| Controllers, REST decorators, interceptors | [`@typeix/resty`](packages/resty) |
| Request isolation and per-transport scopes | [Request isolation](#request-isolation) |
| Security: identity, rules, `@Guard` | [Security](#security) · [`@typeix/resty-security`](packages/resty-security) |
| Dependency injection and injector scopes | [`@typeix/di`](packages/di) |
| Module graph and `exports`/`imports` | [`@typeix/modules`](packages/modules) |
| Route definitions and matching | [`@typeix/router`](packages/router) |
| OpenAPI documents and docs UI | [`@typeix/resty-swagger`](packages/resty-swagger) |
| GraphQL schema, resolver scope, query limits | [`@typeix/resty-graphql`](packages/resty-graphql) |
| Identity and access rules, `@Guard` | [`@typeix/resty-security`](packages/resty-security) |
| Caching a method result, Redis or in-process | [`@typeix/resty-caching`](packages/resty-caching) |
| Decorator metadata and caching | [`@typeix/metadata`](packages/metadata) |
| Contributing and issue guidelines | [CONTRIBUTING.md](CONTRIBUTING.md) |

## Questions
For questions and support please use the official Discord channel. 
The issue list of this repo is exclusively for bug reports and feature requests.

## Issues
Please make sure to read the [Issue Reporting Checklist](https://github.com/typeix/typeix/blob/master/CONTRIBUTING.md#-submitting-an-issue) before opening an issue. 
Issues not conforming to the guidelines may be closed immediately.

## Consulting
With official support, you can get expert help straight from Typeix core team. We provide dedicated technical support, migration strategies,
advice on best practices (and design decisions), PR reviews, and team augmentation.

## Support
Typeix is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. 
If you'd like to join them, please [read more here](https://docs.typeix.com/support).

## Stay in touch
* Website - [https://typeix.com](https://typeix.com)
* Twitter - [@typeixframework](https://twitter.com/typeixframework)

## License

Typeix is [MIT licensed](LICENSE).

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
