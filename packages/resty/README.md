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

// START SERVER
async function bootstrap() {
  const server = createServer();
  const injector = await pipeServer(server, Application);
  await pipeWebSocket(server, Application);              // @typeix/resty-ws
  await pipeGraphQL(server, Application, {path: "/graphql"});   // @typeix/resty-graphql
  await pipeSwagger(server, Application, {path: "/docs"});      // @typeix/resty-swagger
  server.on("error", e => console.error(e));
  server.listen(3000);
  return injector;
}

export default bootstrap();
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
  `undefined` ends the response with no body. A native web `Response` or `ReadableStream` is written as the HTTP
  response itself — see [Web responses](#web-responses).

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
| `@BodySchema(schema, options?)` | parameter | inject the payload validated by a Standard Schema — see [Request body](#request-body) |
| `@Query(options?)` | parameter | inject the query string as an object — see [Query parameters](#query-parameters) |
| `@QuerySchema(schema, options?)` | parameter | inject the query string validated by a Standard Schema |
| `@ResponseSchema(schema, options?)` | method | validate the return value against a Standard Schema — see [Response validation](#response-validation) |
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
| `schema` | a Standard Schema (Zod, Valibot, ArkType, ...) validating the decoded value; its parsed output replaces the value |
| `required` | an empty body is a 400 instead of `undefined` |
| `raw` | deliver the bytes untouched |
| `contentType` | accepted types; anything else is a 415. Unset accepts anything, decoding JSON as JSON and anything else as a string |
| `limit` | maximum bytes, a 400 above it |

| Failure | Status |
|---|---|
| payload is not valid JSON | **400** |
| `transform` or `validate` threw | **400** |
| `schema` reported issues | **400** |
| empty body with `required: true` | **400** |
| payload above `limit` | **400** |
| list type declared, non-array payload | **400** |
| `contentType` list rejects the request | **415** |

A body failure is written on the response rather than thrown, so it does **not** reach `@OnError()` —
re-dispatching would let an error route rewrite the 400, and with none registered, overwrite it with a 404.

### Standard Schema validation

`@BodySchema(schema)` is the typed shortcut for `@Body({schema})`. Any [Standard Schema v1](https://standardschema.dev)
validator works without adding a validation library to resty: Zod, Valibot, ArkType and others expose `~standard.validate`.

```ts
import {z} from "zod";

const CreateOrder = z.object({
  id: z.string(),
  total: z.number().positive()
});

@POST("/orders")
create(@BodySchema(CreateOrder) order: z.infer<typeof CreateOrder>): Promise<Order> {
  return this.orders.create(order);
}
```

Validation may be asynchronous. The schema's parsed output — coerced values, defaults, stripped keys — is what the
handler receives. A failure answers **400** with the refusal body and a structured `issues` array next to `message` and
`statusCode`:

```json
{
  "message": "@Body: id: Required; total: Expected number",
  "statusCode": 400,
  "issues": [
    {"message": "Required", "path": ["id"]},
    {"message": "Expected number", "path": ["total"]}
  ]
}
```

TypeScript cannot infer a parameter type from a decorator argument; declare the parameter with `z.infer<typeof Schema>`
(or the equivalent of your validator). `validateStandardSchema(schema, value, source, status?)` is exported for
programmatic use, and `isStandardSchema(candidate)` for feature detection.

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

## Query parameters

`@Query()` delivers the query string as a plain object:

```ts
@GET("/orders")
list(@Query() filter: any): Promise<Order[]> {
  return this.orders.list(filter);
}
```

Without a schema, values are the raw strings from `URLSearchParams`. A key sent once is a string; a key sent twice is
an array. When the parameter is typed as `Number` or `Boolean`, values are coerced (`"2"` becomes `2`, `"true"`
becomes `true`; an unparseable number stays the raw string).

| Form | Effect |
|---|---|
| `@Query()` | the query object as strings, coerced when the parameter is typed `Number` or `Boolean` |
| `@Query() filter: FilterDto` | query object as strings; `@typeix/resty-swagger` documents one parameter per property of `FilterDto` |
| `@QuerySchema(schema)` / `@Query({schema})` | validate with a Standard Schema; the parsed output is delivered |
| `@Query({required: true})` | answer 400 when no query parameter was sent |

```ts
const ListOrders = z.object({page: z.coerce.number().int(), q: z.string().optional()});

@GET("/orders")
list(@QuerySchema(ListOrders) query: z.infer<typeof ListOrders>): Promise<Order[]> {
  return this.orders.list(query);
}
```

Query parameters are resolved immediately before the handler, next to the body, so a gating interceptor that refuses a
request never reaches them. A validation failure answers **400** with the same refusal shape as `@Body()` — `message`,
`statusCode` and `issues` — and like a body failure it is written on the response instead of reaching `@OnError()`.

A schema-based query is also expanded into OpenAPI query parameters by `@typeix/resty-swagger`.

## Response validation

`@ResponseSchema(schema)` validates what a handler returns before the router serialises it:

```ts
@ResponseSchema(OrderSchema)
@GET("/orders/<id>")
get(@PathParam("id") id: string): Promise<Order> {
  return this.orders.get(id);
}
```

The schema's parsed output is what gets serialised. A violation is a server contract error: the response is **500** with
the same refusal shape (`message`, `statusCode`, `issues`) written directly, not thrown into `@OnError()`.

Validation is skipped for a native `Response`, a `ReadableStream`, a `Buffer`, and for a handler that already ended the
response. Pass `@ResponseSchema(schema, {enabled: false})` to keep the documentation declaration while disabling the
runtime check, or leave the decorator off entirely to opt out.

## Web responses

A handler may return a native web `Response` or `ReadableStream` instead of a value to serialise:

```ts
@GET("/events")
events(): Response {
  return new Response(stream, {
    status: 200,
    headers: {"content-type": "text/event-stream", "cache-control": "no-cache"}
  });
}
```

The router writes the response status, headers and body stream directly, preserving multiple `Set-Cookie` headers and
applying backpressure; a client disconnect cancels the body stream. A bare `ReadableStream` is written as **200** with
`application/octet-stream` unless a content type was already set by an interceptor or `@Produces()`. A `Response`
without a body (`204`, `304`, ...) ends with no body. Existing Node request/response types are unchanged: `getRequest`
and `getResponse` still deliver `IncomingMessage` / `ServerResponse`.

The writer helpers are exported for adapters and tests: `isWebResponse(value)`, `isWebReadableStream(value)`,
`writeWebResponse(target, response)` and `writeWebStream(target, stream, contentType?)`.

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

## Telemetry hooks

Resty carries a dependency-free telemetry contract: a package or the application publishes a provider under the
`TELEMETRY` token on the shared injector and one server span is started per request. No OpenTelemetry dependency is
required in the core.

```ts
export const TELEMETRY = "@typeix:telemetry"; // provider shape: {startSpan(name, {kind, attributes})}
export const ROUTE_INFO = "@typeix:routeInfo"; // {controller, handler, method, path}
```

The span is opened before routing when `pipeServer` mounts the application, so an unmatched route and an `OPTIONS`
preflight are covered as well as a handled route. It is named `HTTP <method> <path>` with `http.request.method`,
`http.route`, `url.path`, `typeix.controller`, `typeix.handler` and `http.response.status_code`. The router publishes
`ROUTE_INFO` on the request injector before the handler runs. A handler exception is recorded on the span with an
error status. Telemetry failures — a throwing tracer or span setter — are swallowed and never change the response or
the exception a handler produced.

The server span context is active for the whole request, so spans started with `runInTelemetrySpan(...)` and
`@TracedRequest(...)` / `@TracedMethod(...)` / AI route spans are children of it. `TelemetrySpanOptions.parent` sets an explicit parent,
`TelemetrySpan.context()` exposes the provider context, and `currentTelemetry()` /
`currentTelemetryContext()` read the active scope.

`getTelemetry(injector)` and `getRouteInfo(injector)` look a token up along the injector parent chain. The telemetry
span contract is `setAttribute`, `recordException`, `setStatus({code, message})`, `end()` and optional `context()`.
Server-wide middleware instrumentation is internal to typeix and not a public registration API.

[`@typeix/resty-observe`](../resty-observe) implements the provider on OpenTelemetry, declares it with
`@ObserveConfiguration`, and ships `@TracedRequest(...)` / `@TracedMethod(...)` for route-level spans.

## Protocol route registry

Protocol packages register the routes they mount on a shared `RouteRegistry`, so a document builder can include them
without knowing the protocol:

```ts
import {
  RouteRegistry,
  ROUTE_REGISTRY,
  getRouteRegistry,
  registerRouteDescriptors,
  getRegisteredRouteDescriptors
} from "@typeix/resty";

registerRouteDescriptors(moduleInjector, "my-protocol", descriptors);
const descriptors = getRegisteredRouteDescriptors(moduleInjector);
```

A `RouteDescriptor` is a `RouteDefinition` with optional `path`, `protocol` and `documentation` (`summary`,
`description`, `tags`, `produces`, `hidden`) fields. `createModuleInjector` publishes one `RouteRegistry` per graph on
the shared injector; registering replaces the descriptors of the same source and bumps `version`, which lets readers
cache a document and rebuild it only when a protocol changed its routes. `@typeix/resty-ai` registers its `@Chat` /
`@Complete` routes as `protocol: "ai"` descriptors and `@typeix/resty-graphql` registers its HTTP endpoints as
`protocol: "graphql"`. `@typeix/resty-swagger` includes them when `includeProtocolRoutes: true` is set.

## Ecosystem

| Package | Adds |
|---|---|
| [`@typeix/resty-ws`](../resty-ws) | websocket controllers on the same injector |
| [`@typeix/resty-socket-io`](../resty-socket-io) | socket.io adapter |
| [`@typeix/resty-swagger`](../resty-swagger) | OpenAPI document and docs UI |
| [`@typeix/resty-graphql`](../resty-graphql) | GraphQL endpoint |
| [`@typeix/resty-ai`](../resty-ai) | AI SDK endpoints: models, tools, streaming |
| [`@typeix/resty-caching`](../resty-caching) | method level caching, Redis or in-process |
| [`@typeix/resty-observe`](../resty-observe) | `@TracedRequest` / `@TracedMethod` spans and the OpenTelemetry adapter for route and AI spans |
| [`@typeix/resty-security`](../resty-security) | identity and access rules |
| [`@typeix/resty-aws-lambda`](../resty-aws-lambda) | Lambda handler |


[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
