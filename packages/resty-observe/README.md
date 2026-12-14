# @typeix/resty-observe

Tracing decorators and OpenTelemetry adapter for the dependency-free telemetry contract in
`@typeix/resty`.

`@typeix/resty` publishes route spans (`HTTP <method> <route>`) with controller, handler and status
attributes, and `@typeix/resty-ai` adds AI route spans (`ai.chat` / `ai.complete`) and tool spans.
Both only run when a provider is published under the `TELEMETRY` token on the shared injector;
otherwise the request path is a no-op. This package turns an OpenTelemetry tracer into that
provider and ships `@Traced(...)` for route-level spans that work with any provider.

## Installation

```bash
npm install @typeix/resty-observe
# optional: the OpenTelemetry API, or pass a tracer/tracerProvider explicitly
npm install @opentelemetry/api
```

`@opentelemetry/api` is an optional peer dependency and is required lazily, so an application that
passes its own tracer or tracer provider does not need to install it.

## Usage

```ts
import {RootModule} from "@typeix/resty";
import {ObserveConfiguration} from "@typeix/resty-observe";
import {NodeTracerProvider} from "@opentelemetry/sdk-trace-node";

const provider = new NodeTracerProvider();
provider.register();

@ObserveConfiguration({serviceName: "orders-api", tracerProvider: provider})
@RootModule({shared_providers: [], controllers: [OrdersController]})
class Application {}
```

Or pass a tracer directly:

```ts
@ObserveConfiguration({tracer})
@RootModule({shared_providers: [], controllers: [OrdersController]})
class Application {}
```

## Configuration

| Option | Meaning |
|---|---|
| `serviceName` | tracer name when `tracerName` is not given |
| `tracerName` | explicit tracer name, defaults to `serviceName` then `"typeix"` |
| `version` | version passed to `getTracer` |
| `tracer` | a pre-built OpenTelemetry tracer; wins over every lookup |
| `tracerProvider` | an object with `getTracer(name, version)` |
| `api` | an OpenTelemetry API object, when not using the lazy `@opentelemetry/api` lookup |

The decorator contributes the provider in the `after-graph` bootstrap phase. When no tracer can be
resolved — no tracer supplied and `@opentelemetry/api` not installed — it publishes nothing and the
application runs with telemetry disabled instead of failing to boot.

## Annotated spans with `@Traced`

`@Traced(name, options)` adds a span around a route handler. It registers `TracedInterceptor` as a
resty request interceptor through `addRequestInterceptor`, so the span is declared on the route and
the service layer stays free of telemetry code.

```ts
import {Controller, GET, PathParam, POST, Body} from "@typeix/resty";
import {Traced} from "@typeix/resty-observe";

@Controller({path: "/orders"})
export class OrdersController {
  @GET("/<id>")
  @Traced("orders.find", {
    attributes: request => ({"order.id": request.route.params.id}),
    resultAttributes: () => ({"order.found": true}),
    errorAttributes: () => ({"order.found": false})
  })
  async find(@PathParam("id") id: string): Promise<Order> {
    return this.orders.find(id);
  }

  @POST()
  @Traced("orders.place", {
    resultAttributes: order => ({"order.id": order.id, "order.total": order.total}),
    errorAttributes: error => ({"order.rejected": error instanceof RouterError ? "unknown-sku" : "payment-refused"})
  })
  async place(@Body({type: OrderInput}) input: OrderInput): Promise<Order> {
    return this.orders.place(input);
  }
}
```

| Option | Meaning |
|---|---|
| `name` | span name, e.g. `"orders.find"`; an empty or missing name throws at definition time |
| `kind` | `"internal"` (default), `"client"` or `"server"` |
| `attributes` | static record, or a function of `InterceptedRequest`, applied when the span starts |
| `resultAttributes` | `(result, request) => record`, applied after the handler returned |
| `errorAttributes` | `(error, request) => record`, applied when the handler threw |

The span is started through `getTelemetry(request.injector)` — the `TELEMETRY` contract, not
OpenTelemetry directly — so it works with `@ObserveConfiguration` or any custom provider. With no
provider published the interceptor runs the handler with no span. A tracer whose `startSpan` throws,
an attribute function that throws or a span method that throws are all swallowed. A failed handler is
recorded with `recordException` and an error status before the error is rethrown; the span always
ends in `finally`.

### Constraints of a request interceptor

- **Start attributes run before `@Body()` / `@Query()`.** Those parameters are resolved immediately
  before the handler, after every interceptor. `attributes` can read path parameters, the URL query
  string and headers; values derived from the payload belong in `resultAttributes` or
  `errorAttributes`.
- **One `@Traced` per method.** Calling `request.handler()` runs the final handler, and the first
  request interceptor that returns a defined result ends the chain. A second `@Traced` on the same
  method throws at definition time instead of silently dropping a span.
- **A short-circuiting interceptor can hide `@Traced`.** A global interceptor that returns a result
  (such as a security chain refusal) ends the chain before controller-level `@Traced` runs.
- **Spans are root spans** unless the active trace context is propagated by the provider; the
  server span and an annotated span are correlated by attributes.
- `@Traced` decorates route handlers. A service method outside a route, an AI route or a GraphQL
  resolver is not wrapped by it.

## Span attributes

- Route spans: `http.request.method`, `http.route`, `url.path`, `typeix.controller`,
  `typeix.handler`, `http.response.status_code`
- Annotated spans: the attributes resolved from `attributes`, `resultAttributes` and
  `errorAttributes`
- AI route spans: `http.route`, `ai.route`, `ai.kind`, `ai.model`, `typeix.handler`
- Tool spans: `gen_ai.tool.name` and `typeix.tool`

Telemetry failures are swallowed by the framework and never change a response or an exception.

## Exports

- `@ObserveConfiguration(config)`, `ObserveConfig`, `ObserveTracerProvider`
- `OpenTelemetryProvider`, `createObserveTelemetry`, `resolveTracer`
- `@Traced(name, options)`, `TracedInterceptor`, `TracedKind`, `TracedAttributes`, `TracedOptions`
