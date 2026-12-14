# @typeix/resty-observe

OpenTelemetry adapter for the dependency-free telemetry contract in `@typeix/resty`.

`@typeix/resty` publishes route spans (`HTTP <method> <route>`) with controller, handler and status
attributes, and `@typeix/resty-ai` adds AI route spans (`ai.chat` / `ai.complete`) and tool spans.
Both only run when a provider is published under the `TELEMETRY` token on the shared injector;
otherwise the request path is a no-op. This package turns an OpenTelemetry tracer into that
provider.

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

## Span attributes

- Route spans: `http.request.method`, `http.route`, `url.path`, `typeix.controller`,
  `typeix.handler`, `http.response.status_code`
- AI route spans: `http.route`, `ai.route`, `ai.kind`, `ai.model`, `typeix.handler`
- Tool spans: `gen_ai.tool.name` and `typeix.tool`

Telemetry failures are swallowed by the framework and never change a response or an exception.
