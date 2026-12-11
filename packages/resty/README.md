<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
framework for building scalable applications.
</p>

# @typeix/resty Typescript framework for Node.js

[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

* [Typeix Official && Documentation](https://typeix.com)
* `@typeix/resty` is typescript lightweight framework for node js
* Requires Node.js `^26.0.0` and TypeScript 6 with `experimentalDecorators` and `emitDecoratorMetadata` enabled

# Resty
Fast, unopinionated, minimalist REST framework for building efficient and scalable applications.
It uses modern TypeScript and combines elements of OOP, Functional Programming and Reactive Programming.

Resty has unique features:

* Dependency Injection
* Method Interceptors
* Modular Application Design
* Request Interceptors
* Routing (Dynamic & Static)
* AWS Lambda Adapter
* Supports MVC Structure


Fast start with [application starter kit](https://github.com/typeix/resty-webapp-starter).

## Bootstrapping

`pipeServer` initialises the module graph — including the `before-graph` and `after-graph` bootstrap contributors and
the package-contributed interceptors they publish — registers every route on the `Router` and stores the module
injector on the root module class under the `"@typeix:moduleInjector"` key, then seals that class. Feature packages
read that key, so they must run **after** `pipeServer` and reuse the same server:

```ts
import {createServer} from "http";
import {pipeServer} from "@typeix/resty";

const server = createServer();
await pipeServer(server, Application);

await pipeWebSocket(server, Application);              // @typeix/resty-ws
await pipeGraphQL(server, Application, {path: "/graphql"});   // @typeix/resty-graphql
await pipeSwagger(server, Application, {path: "/docs"});      // @typeix/resty-swagger

server.listen(3000);
```

Things worth knowing:

- **Calling `pipeServer` twice on one server does not merge applications.** Each call pipes its own `Router`, both
  listen to `request`, and the one that does not match answers 404 — so every request fails. Put all modules in one
  graph and use module `path` for versioning.
- **The root module class is sealed**, so `pipeServer` cannot be used to stash state on it. Feature packages keep their
  state in `WeakMap`s keyed by the class.
- **Route registration is logged at `debug` level**, not `info`. Use `level: "debug"` on the `Logger` to see one line
  per route.

### `ServerConfig`

The third argument of `pipeServer`:

```ts
await pipeServer(server, Application, {
  interceptors: [AuthInterceptor]
});
```

| Option | Default | Description |
|---|---|---|
| `interceptors` | – | request interceptors applied to **every** route, before controller and method interceptors |
| `useSyncInjector` | `false` | resolve the module graph with `SyncInjector` instead of the async `Injector`; a bootstrap contributor that returns a `Promise` then fails the boot, because the sync injector never awaits |
| `isMockServer` | `false` | bind mock request/response providers, used by `fakeHttpServer` |
| `mockProviders` | – | extra providers for the mock server |

The resolved configuration is published on the root module injector under the `SERVER_CONFIG` token, so extension
packages register their routes with the same settings. See
[application wide interceptors](#application-wide-interceptors).

### Building the graph without an http server

`pipeServer` is a transport: it builds the graph, attaches the routes and pipes the `Router` into a listener. A
transport that owns its own listener — gRPC, for instance — needs the first part only:

```ts
import {createModuleInjector, SERVER_CONFIG} from "@typeix/resty";

const {moduleInjector, config} = await createModuleInjector(Application, {interceptors: [AuthInterceptor]});
const injector = moduleInjector.getInjector(Application);
```

`createModuleInjector` publishes `Router` and `Logger` in `shared_providers`, resolves `SERVER_CONFIG`, runs the
bootstrap contributors of the graph and stores the injector on the class under `@typeix:moduleInjector`. A second
transport on the same class reuses that injector instead of building a second graph.

`shared_providers` may be declared by **any** module of the import graph, not only the root one, and a value that has
to be visible from every feature module belongs there: module injectors are siblings, so a value published on the root
module injector is invisible to them. See
[`@typeix/modules`](../modules/README.md#shared-providers).

## Usage
In example below you can find basic application server starter:
```ts
import {
  pipeServer, Controller, Inject, ResolvedRoute, IResolvedRoute,
  GET, POST, OnError, RootModule, Logger, Router,
  addRequestInterceptor, BodyAsBufferInterceptor
} from "@typeix/resty";
import {IncomingMessage, ServerResponse, createServer} from "http";
// resty supports http, https, http2

@Controller({
  path: "/",
  interceptors: [], // controller request interceptors executed in order
  providers: []  // providers created on each request
})
class HomeController {

  @Inject()
  private request: IncomingMessage;

  @Inject()
  private response: ServerResponse;

  @ResolvedRoute()
  private route: IResolvedRoute;

  @GET()
  actionGet() {
    return this.route.method.toUpperCase() + " ACTION";
  }

  @POST()
  @addRequestInterceptor(BodyAsBufferInterceptor)
  actionAjax(body: Buffer) {
    return JSON.stringify(body.toString());
  }

  // will match all routes on this controller
  @OnError("*")
  errorCase() {
    return "FIRE ERROR CASE";
  }

  @GET("redirect")
  actionRedirect() {
    this.response.setHeader("Location", "/mypage");
    this.response.writeHead(307);
    this.response.end();
  }
}

// DEFINE MODULE 
@RootModule({
  imports: [], // import other modules, created at application bootstrap
  shared_providers: [
    {
      provide: Logger,
      useFactory: () => new Logger({ options: {level: "debug"}})
    },
    Router
  ],
  providers: [], // providers created at application bootstrap
  controllers: [HomeController] // define controllers
})
class ApplicationModule {}

// START SERVER
async function bootstrap() {
  const server = createServer();
  const injector = await pipeServer(server, ApplicationModule);
  server.on("error", e => console.error(e));
  server.listen(3000);
  return injector;
}

export default bootstrap();
```

## Controllers

A controller is a class with `@Controller({path, interceptors?, providers?})`. Its `path` is prefixed to every route it
declares.

- **A new controller instance is created per request** from a child injector that is destroyed on `response.finish`.
  That is what makes `@Inject() private request: IncomingMessage` legal, and it also means anything in
  `@Controller({providers: [...]})` is per request.
- **Handler arguments come from the injector**, not from parameter decorators. `getProviders` resolves them; a
  parameter decorated with `@Inject(TOKEN)` is injected, and the rest reflect their declared type.
- **The return value is written directly**: an object is `JSON.stringify`-ed, a `Buffer` or string is sent as is, and
  `undefined` ends the response with no body.

## Decorators

Resty re-exports everything from `@typeix/di`, `@typeix/modules`, `@typeix/metadata`, `@typeix/logger`,
`@typeix/router` and `@typeix/utils`, so a single import is usually enough.

| Decorator | Level | Purpose |
|---|---|---|
| `@Controller({path, interceptors?, providers?})` | class | declare a controller and its path prefix |
| `@RootModule({...})` | class | application root module |
| `@Module({...})` | class | feature module |
| `@GET(path?)` `@POST` `@PUT` `@DELETE` `@PATCH` `@HEAD` `@OPTIONS` `@TRACE` `@CONNECT` | method | REST route, `path` may be a string or a `RegExp` |
| `@OnError(path?)` | method | error handler for the controller, `"*"` matches all routes |
| `@PathParam(name)` | parameter | inject the named route parameter |
| `@Body(options?)` | parameter | inject the decoded request payload — see [Request body](#request-body) |
| `@ResolvedRoute()` | property/parameter | inject the resolved route |
| `@Inject(token?)` | property/parameter | inject a provider |
| `@Injectable()` | class | register a class as a provider |
| `@AfterConstruct()` | method | run immediately after the instance is created |
| `@CreateProvider()` | property | create a fresh provider at the injection point, ignoring the parent |
| `@AsyncInterceptor()` | method | intercept an async method call |
| `@Produces(contentType)` | method | declare the response content type |
| `@addRequestInterceptor(Class, args?)` | method/class | request interceptors, executed in order |

Route paths support `<param>` and `<param:(regex)>`:

```ts
@GET("/users/<id:(\\d+)>")   // only digits
@GET("/files/<name>")        // any single segment
@GET("*")                    // catch-all
```

## Request body

`@Body()` decodes the payload and delivers it to the parameter, the counterpart of the automatic response
serialisation:

```ts
@POST("/orders")
create(@Body() order: OrderDto): Promise<Order> {
  return this.orders.create(order);
}
```

`order` is an **instance** of `OrderDto` (`instanceof` holds), and a class default the payload omitted survives.
A TypeScript interface erases to `Object`, so name the type instead:

```ts
@POST("/orders")
create(@Body({type: OrderDto}) order: OrderDto): Promise<Order> {}
```

| Option | Effect |
|---|---|
| `type` | what to build, when the parameter is an interface or `any`; `[Dto]` for a list |
| `transform` | `(raw: Buffer, contentType: string) => any`, wins over `type` |
| `validate` | `(value) => void`, a throw becomes a 400 |
| `required` | an empty body is a 400 instead of `undefined` |
| `raw` | deliver the bytes untouched |
| `contentType` | accepted types; anything else is a 415. Unset accepts anything, decoding JSON as JSON and anything else as a string |
| `limit` | maximum bytes, a 400 above it |

| Failure | Status |
|---|---|
| payload is not valid JSON | **400** |
| `transform` or `validate` threw | **400** |
| empty body with `required: true` | **400** |
| payload above `limit` | **400** |
| list type declared, non-array payload | **400** |
| `contentType` list rejects the request | **415** |

A body failure is written on the response rather than thrown, so it does **not** reach `@OnError()` —
re-dispatching would let an error route rewrite the 400, and with none registered, overwrite it with a 404.

Content types, when `contentType` is not set: `application/json` and any `+json` are parsed, an absent
`Content-Type` is treated as JSON (what `curl -d` sends), and any other type is delivered as a **string**
rather than failing. Set `contentType` to be strict.

A list is `@Body({type: [LineDto]})`: every element becomes an instance, and a single object where a list
is declared answers 400 rather than handing the handler the wrong shape.

A parameter without `@Body()` is looked up as an injector token, so an undecorated body parameter fails with
`No provider Object` — and a DTO that happens to be a registered provider silently receives an **empty
instance**. The decorator is required, never inferred.

The body is read immediately before the handler, so an interceptor that refuses a request never buffers or parses it.
`@Body()` maps the top level only; use `transform` for a nested or non-JSON format.

`@Body()` is not tied to a verb: `POST`, `PUT`, `PATCH` and `DELETE` all reach the handler with the decoded payload,
and a `DELETE` payload works even though it is unusual — it has no defined semantics and a proxy may strip it, so use
it only for payloads you control end to end. A `GET`/`HEAD` body is read but meaningless, and OpenAPI documents no
request body for those verbs.

`@typeix/resty-swagger` reads the same declaration, so one `@Body()` produces the decoded value **and** the request
body in the generated OpenAPI document: a `$ref` to the DTO for a class, an array for `[Dto]`, binary for `raw`, and
the primitive type for `number`. See its *Body from `@Body()`* section.

## Interceptors

A request interceptor runs before the handler and may transform the request — the body is the usual reason:

```ts
@POST()
@addRequestInterceptor(BodyAsBufferInterceptor)
action(body: Buffer) {
  return body.toString();
}
```

`BodyAsBufferInterceptor` is exported by resty and publishes the raw bytes as `Buffer`. Method interceptors come from
`@typeix/di` (`@AsyncInterceptor()` plus `createMethodInterceptor` / `createInterceptors` for programmatic use).

!!! warning "`method.handler()` skips the rest of the chain"

    `InterceptedRequest.handler` calls the **final** handler, not the next interceptor. An interceptor that calls it
    bypasses every interceptor registered after it. `@Body()` therefore resolves at invoke time rather than as a
    chain step, and a custom interceptor that must run before the handler should be the only one, or wrap the work
    in the handler itself.

## Application wide interceptors

`ServerConfig.interceptors` applies an interceptor to **every** route, before any controller or method interceptor.
This is the hook an authentication or authorization layer uses, because it cannot rely on each controller remembering
to declare it.

```ts
await pipeServer(server, Application, {
  interceptors: [AuthInterceptor]
});
```

Order inside one request: application wide interceptors → `@Controller({interceptors})` → `@addRequestInterceptor`.
The first interceptor that returns a value short-circuits the rest, which is how a filter denies a request; it must
return a value or throw, never call `response.end()` on its own.

The resolved configuration is also published on the root module injector under the `SERVER_CONFIG` token, so
extension packages register their own routes with the same interceptors:

```ts
import {SERVER_CONFIG, createRouteHandler, createRouteDefinition, GET} from "@typeix/resty";

const config = injector.get(SERVER_CONFIG);
router.get(path, createRouteHandler(createRouteDefinition({name: "handler", decorator: GET}, MyEndpoints), config), injector);
```

`@typeix/resty-swagger` and `@typeix/resty-graphql` do exactly this for `/docs` and `/graphql`, so those endpoints are
subject to the same chain as application routes.

### Installing an interceptor from a package

A package that builds its interceptor from the application graph - it needs the authenticator the injector created, for
instance - publishes it as an `after-graph` bootstrap contributor, not by writing a value after the graph exists:

```ts
import {addBootstrapContributors} from "@typeix/modules";

addBootstrapContributors(Application, {
  after: [({injector}) => ({
    interceptors: [{provide: AuthInterceptor, useValue: new AuthInterceptor(injector)}]
  })]
});
```

`createModuleInjector` puts those entries first in `ServerConfig.interceptors` — before a package that still publishes
`APPLICATION_INTERCEPTORS` metadata and before the ones passed to `pipeServer` itself. Contributors run while the graph
is being built, which is what makes the root module injector available to them.

`APPLICATION_INTERCEPTOR_FACTORIES` is the older form of the same idea and is still honored for packages written
against it; new code should use the contributor, which is one mechanism for every package instead of one metadata key
per package.

## Ecosystem

| Package | Adds |
|---|---|
| [`@typeix/resty-ws`](../resty-ws) | websocket controllers on the same injector |
| [`@typeix/resty-socket-io`](../resty-socket-io) | socket.io adapter |
| [`@typeix/resty-swagger`](../resty-swagger) | OpenAPI document and docs UI |
| [`@typeix/resty-graphql`](../resty-graphql) | GraphQL endpoint |
| [`@typeix/resty-security`](../resty-security) | identity and access rules |
| [`@typeix/resty-aws-lambda`](../resty-aws-lambda) | Lambda handler |


[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
