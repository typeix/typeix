# @typeix/resty-ai

AI endpoints for the [typeix](https://typeix.com) framework, on top of the
[Vercel AI SDK](https://ai-sdk.dev).

Models are dependency injected providers, tools are dependency injected services, and a route is a
controller method. The package adds nothing to the SDK's model of a generation - it wires the SDK
into the framework that is already there: decorators discovered from module metadata, one child
injector per request, and routes registered through resty's own pipeline so the security and
logging interceptors cover them like any other endpoint.

```ts
import {createServer} from "http";
import {pipeServer, RootModule, Module, Inject} from "@typeix/resty";
import {AIConfiguration, AIController, Chat, Messages, pipeAI} from "@typeix/resty-ai";

@AIConfiguration({
  providers: [{name: "cloud", type: "openai", apiKey: process.env.OPENAI_API_KEY}],
  default: "cloud>gpt-5-mini"
})
@RootModule({shared_providers: [], controllers: [], imports: [AgentModule]})
class Application {
}

const server = createServer();
await pipeServer(server, Application);
await pipeAI(server, Application);
server.listen(8080);
```

## Contents

- [Install](#install)
- [Quick start](#quick-start)
- [Providers](#providers)
- [Middleware](#middleware)
- [Controllers and routes](#controllers-and-routes)
- [Documenting the AI routes](#documenting-the-ai-routes)
- [Parameters](#parameters)
- [Tools](#tools)
- [Streaming](#streaming)
- [Observability](#observability)
- [Errors](#errors)
- [Usage and the injector](#usage-and-the-injector)
- [Calling a model outside a route](#calling-a-model-outside-a-route)
- [Configuration reference](#configuration-reference)
- [API reference](#api-reference)
- [Notes for maintainers](#notes-for-maintainers)

## Install

```bash
npm install @typeix/resty-ai ai
```

`ai` is a required peer. Every provider package is optional and only loaded when a descriptor asks
for it, so an application that talks to Ollama never installs `@ai-sdk/anthropic`:

```bash
npm install @ai-sdk/openai          # type: "openai"
npm install @ai-sdk/anthropic       # type: "anthropic"
npm install @ai-sdk/google          # type: "google"
npm install @ai-sdk/openai-compatible  # type: "openai-compatible", "ollama", "vllm"
npm install zod                     # tool input schemas, optional
```

Node 26 and TypeScript 6, like the rest of the monorepo.

## Quick start

A controller, a toolset, and the module that holds them:

```ts
import {Inject, Injectable, Module} from "@typeix/resty";
import {z} from "zod";
import {AIController, AiTool, AiToolset, Chat, Messages, Prompt, Complete} from "@typeix/resty-ai";

@Injectable()
class Orders {
  async find(id: string): Promise<object> {
    return {id, total: 42};
  }
}

@AiToolset({prefix: "order."})
class OrderTools {
  @Inject() private readonly orders: Orders;

  @AiTool({
    description: "Look up an order by its id",
    inputSchema: z.object({id: z.string().describe("the order id, e.g. ORD-42")})
  })
  async find(input: {id: string}): Promise<object> {
    return this.orders.find(input.id);
  }
}

@AIController({path: "/agent", providers: [OrderTools]})
class AgentController {
  @Inject() private readonly orders: Orders;

  /** streams: the wrapper builds the call and pipes it */
  @Chat({model: "cloud>gpt-5", tools: ["order.find"]})
  async support(@Messages() messages: Array<any>): Promise<void> {
  }

  /** buffered: the return value travels back through the router */
  @Complete({model: "cloud>gpt-5-mini"})
  async classify(@Prompt() prompt: string): Promise<{label: string}> {
    return {label: prompt.length > 8 ? "long" : "short"};
  }
}

@Module({providers: [Orders, OrderTools], controllers: [AgentController]})
class AgentModule {
}
```

`POST /agent/support` with `{"messages": [{"role": "user", "content": "where is ORD-42"}]}` streams
a UI message stream; `POST /agent/classify` with `{"prompt": "..."}` returns one JSON document.

## Providers

`@AIConfiguration` declares the provider families. Each descriptor is built once, at boot, and the
SDK provider registry resolves `namespace>model` ids through it.

| `type` | package | notes |
|---|---|---|
| `openai` | `@ai-sdk/openai` | API key from `OPENAI_API_KEY` when the descriptor omits it |
| `anthropic` | `@ai-sdk/anthropic` | API key from `ANTHROPIC_API_KEY` |
| `google` | `@ai-sdk/google` | API key from `GOOGLE_API_KEY` |
| `openai-compatible` | `@ai-sdk/openai-compatible` | any server speaking the OpenAI wire format |
| `ollama` | `@ai-sdk/openai-compatible` | preset: `http://127.0.0.1:11434/v1`, no retries |
| `vllm` | `@ai-sdk/openai-compatible` | preset: `http://localhost:8000/v1`, no retries |
| `factory` | yours | a function that returns any provider instance |

```ts
@AIConfiguration({
  separator: ">",
  default: "cloud>gpt-5-mini",
  providers: [
    {name: "cloud", type: "openai", apiKey: process.env.OPENAI_API_KEY},
    {name: "claude", type: "anthropic"},
    {name: "gemini", type: "google"},
    {name: "router", type: "openai-compatible", baseURL: "https://openrouter.ai/api/v1",
     apiKey: process.env.ROUTER_KEY, includeUsage: true},
    {name: "ollama", type: "ollama"},
    {name: "gpu", type: "vllm", baseURL: "http://gpu-node:8000/v1", models: ["Qwen/Qwen3-32B"]},
    {name: "bedrock", type: "factory", factory: () => createAmazonBedrock({region: "eu-central-1"})}
  ],
  aliases: {
    fast: "ollama>llama3.2:3b",
    smart: "claude>claude-sonnet-4-5"
  }
})
```

`ollama` and `vllm` are presets of `openai-compatible`, because both servers speak the OpenAI wire
format and there is no `@ai-sdk/vllm` on npm. What the preset changes is the defaults: a local
address, and `maxRetries: 0`, because a retry storm against a server that is down is worse than one
clear error.

A family can also be told what it *cannot* do, and `pipeAI` reports the mismatch at boot instead of
leaving a model to silently ignore a tool list:

```ts
{name: "gpu", type: "vllm", capabilities: {structuredOutput: false}}
```

```text
[resty-ai] POST /agent/summarize targets "gpu>Qwen3-32B" which declares no structured output
           support, the output specification will not be enforced
```

`strict: true` turns those diagnostics into a boot failure.

## Middleware

`@AIConfiguration({middleware})` hands a chain of SDK middlewares to the provider registry, which
wraps **every model of every provider** with it. The package never wraps a model itself, so a chain
declared here runs for a route, for a `@AIModel()` parameter and for the engine alike - they all
resolve their model through the registry, and there is no second place to configure it.

```ts
@AIConfiguration({
  providers: [{name: "cloud", type: "openai"}],
  middleware: [budget, timing]
})
```

A middleware is a `LanguageModelV4Middleware` - the type lives in `@ai-sdk/provider`, which ships
with `ai` - an object carrying `specificationVersion: "v4"` and any of these:

| hook | runs | receives |
|---|---|---|
| `transformParams` | before every call | `{type, params, model}`, where `type` is `"generate"` or `"stream"` |
| `wrapGenerate` | around a buffered call | `{doGenerate, doStream, params, model}` |
| `wrapStream` | around a streamed call | `{doGenerate, doStream, params, model}` |
| `overrideProvider`, `overrideModelId`, `overrideSupportedUrls` | at resolution | `{model}`, to change what the provider reports |

```ts
/** a ceiling no route can ask its way past */
const budget = {
  specificationVersion: "v4",
  transformParams: async ({params}) => ({
    ...params,
    maxOutputTokens: Math.min(params.maxOutputTokens ?? 512, 512)
  })
};

/** what every call cost, by model */
const timing = {
  specificationVersion: "v4",
  wrapGenerate: async ({doGenerate, model}) => {
    const started = Date.now();
    try {
      return await doGenerate();
    } finally {
      logger.info({model: `${model.provider}>${model.modelId}`, ms: Date.now() - started});
    }
  },
  wrapStream: async ({doStream, model}) => {
    const started = Date.now();
    try {
      return await doStream();
    } finally {
      logger.info({model: `${model.provider}>${model.modelId}`, ms: Date.now() - started});
    }
  }
};
```

`doGenerate()` and `doStream()` take no argument: the parameters are already bound. `params` inside a
`wrap` hook is what every `transformParams` before it produced.

**The chain is an order, not a set.** The first middleware transforms first and the last sits
directly around the model, so each `transformParams` sees the output of the one before it:

```text
outer.transformParams(temperature 0.9)
  outer.wrapGenerate(0.1)
    inner.transformParams(0.1)
      inner.wrapGenerate(0.2)
        doGenerate(0.2)
```

That is why `pipeAI(server, Class, {middleware})` *concatenates* onto the declared chain instead of
replacing it: declared first means outermost.

Four things worth knowing:

- **One instance for the whole application.** The objects come from the `@AIConfiguration` object
  literal and are built once at boot, and the hooks receive nothing but the call - so a middleware
  cannot see the request. A per request concern belongs in a tool, an interceptor or `@AiContext()`.
- **A stream is not over when the wrapper returns.** `doStream()` resolves once the provider has set
  the call up, before the deltas flow, so a `wrapStream` that times the call measures the time to
  the first chunk rather than the whole generation.
- **The chain is applied once per model id.** `AiModelRegistry` caches what it resolves, so a route
  that runs a thousand times does not wrap a thousand times.
- **Nothing declared, nothing wrapped.** Without `middleware` the registry hands out the bare model.
  To wrap one call instead of the application, use the SDK's `wrapLanguageModel` on the model you
  build yourself.

The SDK ships a few of its own - `extractReasoningMiddleware`, `simulateStreamingMiddleware`,
`addToolInputExamplesMiddleware` - and they take the same shape.

## Controllers and routes

`@AIController` is a resty `@Controller` with AI routes. The class still belongs in
`@RootModule({controllers})` or a feature module's `controllers`, and `pipeAI` discovers it from the
live module injector.

| decorator | route | behaviour |
|---|---|---|
| `@Chat(options?)` | `POST` | streams; the wrapper writes the response |
| `@Complete(options?)` | `POST` | buffers; the return value is serialised by the router |

Both take the same options, and every one of them is optional - a route only declares what it
changes:

```ts
@Chat({
  model: "smart",                 // an alias, or "namespace>model"
  path: "/support",               // appended to the controller path, defaults to the method name
  system: "You are a support agent.",
  tools: ["order.find"],          // the tools this route may call, all of them when unset
  stream: "text",                 // "ui" (default) or "text"
  temperature: 0.2,
  maxOutputTokens: 1024,
  maxSteps: 4,
  toolChoice: "auto",
  stopSequences: ["\n\n"],
  providerOptions: {openai: {reasoning: {effort: "low"}}}
})
```

`system` is mapped onto the SDK's `instructions`, and `maxSteps` onto its `stopWhen` - the number of
model steps is a stop condition in v7, not a setting.

A `@Chat` method has two shapes. Return nothing and the wrapper builds the call from the decorator
and the parameters:

```ts
@Chat({model: "fast"})
async support(@Messages() messages: Array<any>): Promise<void> {
}
```

Or return a call you built yourself, for a model chosen at runtime, `prepareStep`, or a multi model
routing decision:

```ts
@Chat({model: "fast"})
async support(@Messages() messages: Array<any>, @AiContext() ctx: AiRequestContext) {
  return this.ai.stream({
    model: ctx.identity()?.grants.includes("ROLE_PREMIUM") ? "smart" : "fast",
    messages,
    abortSignal: ctx.abortSignal
  });
}
```

## Documenting the AI routes

`@Chat` and `@Complete` are not REST verb decorators, so `@typeix/resty-swagger` does not discover AI
routes from controller metadata alone. `pipeAI` therefore registers every AI route as a protocol
route descriptor on the shared route registry (`protocol: "ai"`), with a `produces` hint:
`text/event-stream` for a streamed `@Chat` and `application/json` for a buffered `@Complete`.

To include them in a document, enable protocol routes on `@typeix/resty-swagger`:

```ts
await pipeServer(server, Application);
await pipeAI(server, Application);
await pipeSwagger(server, Application, {
  path: "/docs",
  includeProtocolRoutes: true
});
```

The option is **off by default**, so existing documents do not gain AI paths until the application
opts in. With it enabled, the document carries the `/agent/*` routes with their `POST` operations
and stream content type; `SwaggerModule.createDocumentFromInjector(moduleInjector, {includeProtocolRoutes: true})`
does the same programmatically. A descriptor at the same verb and path as an application controller
route is skipped, and explicit `@ApiOperation`, `@ApiBody`, `@ApiProduces`, `@ApiExcludeEndpoint` and
other swagger decorators on the method still win over the descriptor hints.

Pipe order does not matter for a `pipeSwagger` mount: the served document follows the route registry
version, so a `pipeAI` call that runs after `pipeSwagger` is reflected on the next request without
re-mounting `/docs`. `SwaggerModule.createDocument` (the static walk without a booted graph) cannot
see protocol descriptors; use `createDocumentFromInjector` or the served document.

`getAIRouteDefinitions(moduleInjector, Application)` still returns the AI routes in the shape
`createDocumentFromDefinitions` accepts, for a fully manual or offline document:

```ts
import {getRouteDefinitions} from "@typeix/resty";
import {SwaggerModule} from "@typeix/resty-swagger";
import {getAIRouteDefinitions} from "@typeix/resty-ai";

const document = SwaggerModule.createDocumentFromDefinitions([
  ...getRouteDefinitions(moduleInjector),
  ...getAIRouteDefinitions(moduleInjector, Application)
]);
```

Pass the root module. `pipeAI` composes every AI path against the **root** module path and never
reads the path of a module that only holds the controller, so that is the basis the document has to
use as well; omit the argument and the paths are composed from the controller and the method alone,
which is what is served when the root declares no `path`. Each returned definition is a resty
`RouteDescriptor` — a `POST` decorator in place of `@Chat`/`@Complete`, plus optional `protocol` and
`documentation` fields — and everything else it reads comes from `allControllerMetadata`, passed
through untouched — so `@ApiOperation`, `@ApiBody`, `@ApiExcludeEndpoint`, a `@Body()` parameter and
the declared parameter and return types all still apply.

## Parameters

| decorator | delivers |
|---|---|
| `@Messages(options?)` | the conversation, as UI or model messages |
| `@Prompt(options?)` | one prompt string |
| `@AIModel(id?)` | a `LanguageModel` instance from the registry |
| `@AiContext()` | `{request, response, injector, route, abortSignal, method, url, identity()}` |

`@Messages()` and `@Prompt()` are built on resty's own `@Body()` through its `transform` option,
which is what makes the ordering right: the payload is read **after** every global, controller and
method interceptor has run, so a request an authenticator refuses is never buffered, and a malformed
payload comes back as a 400 from the framework rather than as an exception inside the handler.

Accepted envelopes:

```jsonc
{"messages": [{"role": "user", "content": "hi"}]}   // a list, UI or model messages
[{"role": "user", "content": "hi"}]                 // or the list itself
{"prompt": "hi"}                                    // @Prompt only
"hi"                                                // a bare string, @Prompt only
```

`@Prompt()` falls back to the text of the last user message when no `prompt` was sent, and reads UI
message `parts` as well as `content`.

```ts
@Messages({required: true, limit: 32 * 1024, contentType: ["application/json"]})
```

## Tools

A tool is a method of a provider. It is discovered from the module metadata, and one instance is
built **per request** from a child injector - exactly like a request scoped graphql resolver - so
`@Inject()` dependencies, the request and the response all work inside it.

```ts
@AiToolset({prefix: "order."})
class OrderTools {
  @Inject() private readonly orders: Orders;

  @AiTool({description: "Look up an order", inputSchema: z.object({id: z.string()})})
  async find(input: {id: string}): Promise<object> {
    return this.orders.find(input.id);
  }

  @AiTool({description: "Refund an order", inputSchema: RefundSchema, needsApproval: true})
  async refund(input: {id: string, reason: string}): Promise<object> {
    return this.orders.refund(input.id, input.reason);
  }
}
```

- The method receives the **validated input object** as its single argument, and the SDK execution
  options (`toolCallId`, `abortSignal`, `messages`) as its second.
- Whatever it returns becomes the tool result. A throw is not fatal: the SDK turns it into a
  `tool-error` part and the model gets a round trip to react to it.
- `needsApproval` maps onto the SDK tool approval, which surfaces as a `tool-approval-request` part
  the client answers with a `tool-approval-response` message - a real round trip, not a convention.
- Tool names must be unique across the application; the scanner refuses a collision at boot, because
  the model calls them by name.
- A toolset is discovered with or without `@AiToolset`; the marker carries the name prefix.

`@AIConfiguration({tools: {...}})` also carries raw SDK tool objects, keyed by the name the model
calls them by. They are merged with the discovered ones and narrowed by the same route allowlist, so
`dynamicTool()` works for schemas unknown at boot.

## Streaming

The response is written by the package, never by the router: resty serialises a returned value, and
a stream is not a value.

```ts
const response = await fetch("http://localhost:8080/agent/support", {
  method: "POST",
  headers: {"content-type": "application/json"},
  body: JSON.stringify({messages: [{role: "user", content: "where is ORD-42"}]})
});
```

`stream: "ui"` (the default) sends the SDK UI message stream, which is what `useChat` reads:

```text
data: {"type":"start"}
data: {"type":"start-step"}
data: {"type":"text-start","id":"0"}
data: {"type":"text-delta","id":"0","delta":"The order "}
data: {"type":"text-end","id":"0"}
data: {"type":"finish-step"}
data: {"type":"finish"}
data: [DONE]
```

`stream: "text"` sends the raw deltas as `text/plain`, for a client that does not speak the UI
protocol.

**Disconnect.** An `AbortController` is wired to the response: when the client goes away the signal
is aborted, which stops the generation and every tool loop with it. The request scope is destroyed on
`finish` and on `close`, so a toolset never outlives its request.

**Native web responses.** A handler may return a native `Response` or `ReadableStream`; the resty
router writes its status, headers and body stream directly. This is the escape hatch for an SDK
helper that produces a response object (for example a UI message stream response) or for custom SSE
headers: return it from the method and the package passes it through to the router instead of
piping a stream result itself.

## Observability

When a telemetry provider is published under the `TELEMETRY` token on the shared injector — for
example with `@ObserveConfiguration` from `@typeix/resty-observe` — the AI route wrapper starts one
span per `@Chat`/`@Complete` route named `ai.<kind> <path>`, with `http.route`, `ai.route`, `ai.kind`,
`ai.model`, `typeix.handler` and `http.response.status_code`. The route span runs inside
`runInTelemetrySpan`, so it nests under the HTTP server span and model or tool calls made during the
route share its trace. Tool executions start a `tool <name>` span with `gen_ai.tool.name` and
`typeix.tool`. A thrown error or a failed tool is recorded on the span with an error status, and the
span always ends with the route.

Telemetry is optional: without a published `TELEMETRY` provider no span is created, and a throwing
telemetry provider is swallowed so it never changes a request or a generation. OpenTelemetry
support lives in `@typeix/resty-observe`.

## Errors

A failure is framed by whether bytes have already been written:

| state | behaviour |
|---|---|
| before the first chunk | the status is set and a JSON body is returned through the router |
| after the first chunk | an in-band `{"type":"error",...}` part, then the stream ends |

```json
{"message": "The service is unavailable.", "statusCode": 500, "correlationId": "2c1d6081"}
```

`errorMasking: true` replaces the message of anything that is not a framework error, and the real
error - with the same correlation id - goes to the logger. A `RouterError` keeps its own status and
message, because those are written for a developer to read.

A payload over `limits.maxBodyBytes` is refused with 413 before anything is buffered.

## Usage and the injector

`@AIConfiguration` publishes three services as **shared providers** while the graph is built, so a controller, a service
or a tool in **any** module takes them through `@Inject()`:

| token | what it is |
|---|---|
| `AiModelRegistry` | `languageModel(id)`, `embeddingModel(id)`, `has`, `list`, `descriptorOf`, `capabilitiesOf` |
| `AiEngine` | `stream(input)`, `generate(input)`, `toolSet(scope, only?)` |
| `AiUsageTracker` | `record`, `snapshot`, `where`, `totals`, `reset` |

They are registered under their **class** token, which is what `@Inject()` takes: there is no second, string spelling of
the same provider to keep in sync, and no token for the scanned tool set either. Tools are engine state — a route
reaches them through `AiEngine.toolSet(scope, only?)` and the engine builds the per request set from the definitions it
scanned at boot, so there is nothing to inject.

Shared providers are built on the injector every module injector is a child of, which is the only place a value is
visible from all of them - module injectors are siblings, so a value published on the root module injector would be
invisible to an imported module. The registry and the usage tracker are built **before** the graph, because they need
nothing but the configuration; the engine is built **after** it, because the tool scan reads module metadata.

```ts
@Inject() private readonly usage: AiUsageTracker;

summary(): object {
  return this.usage.totals();   // {calls, inputTokens, outputTokens, totalTokens}
}
```

Every model call the package builds is recorded, with the model, the route, the tokens and the
duration. A call you build yourself is recorded when you pass the engine's `onEnd` through - the
engine chains its own reporter behind yours.

The decorator cannot be combined with `useSyncInjector: true`, because building the provider registry is asynchronous
and the sync injector never awaits a factory: the boot fails with a message saying so rather than resolving a `Promise`
as a service.

## Calling a model outside a route

The engine holds no request state, so one instance serves every concurrent caller:

```ts
@Injectable()
class Summarizer {
  @Inject() private readonly ai: AiEngine;

  async summarize(transcript: string): Promise<string> {
    const {text} = await this.ai.generate({
      model: "fast",
      prompt: transcript,
      system: "Summarise in one sentence."
    });
    return text;
  }
}
```

### Tools in background work

`AiToolScope` takes an optional fourth constructor argument of context providers installed on each
tool's child injector, so a tool resolved outside an HTTP request can still inject a tenant or job
context. Pass the scope to the engine and destroy it when the work is done:

```ts
const scope = new AiToolScope(moduleInjector, undefined, undefined, [
  {provide: TenantContext, useValue: tenant}
]);
try {
  const result = await engine.generate({prompt: transcript, scope});
} finally {
  scope.destroy();
}
```

For background services that do not need a tool scope, `moduleInjector.runInScope(providers, work)`
from `@typeix/modules` builds scoped module children with the same context providers and disposes
them afterwards; see [`@typeix/modules`](../modules/README.md#scoped-execution-outside-a-request).

## Configuration reference

`@AIConfiguration` declares them on the root module; `pipeAI(server, Class, config)` merges an
explicit object over it, per key. Setting `providers`, `default`, `aliases`, `separator` or
`middleware` - the keys the registry was built from - rebuilds the registry and republishes it on
the shared injector; the other keys only need a new engine.

| option | default | meaning |
|---|---|---|
| `providers` | — | the provider descriptors, **required** |
| `separator` | `":"` | between the namespace and the model id |
| `default` | — | model used when a route names none |
| `aliases` | — | alias to model id, expanded before resolution |
| `middleware` | — | SDK middlewares wrapped around every model, concatenated onto the declared chain |
| `limits.maxSteps` | — | model steps, mapped onto `stopWhen` |
| `limits.maxOutputTokens` | — | generated tokens per step |
| `limits.timeoutMs` | — | whole call timeout |
| `limits.maxBodyBytes` | — | refuse a larger payload with 413 |
| `tools` | — | raw SDK tool objects, next to the discovered ones |
| `stream` | `"ui"` | wire format of a streamed response |
| `errorMasking` | `false` | replace a provider message after the stream started |
| `maskedMessage` | — | the message a masked error carries |
| `strict` | `false` | turn boot diagnostics into a failure |

## API reference

**Decorators** — `AIConfiguration`, `AIController`, `Chat`, `Complete`, `Messages`, `Prompt`,
`AIModel`, `AiContext`, `AiToolset`, `AiTool`

**Functions** — `pipeAI`, `buildModelRegistry`, `scanAIControllers`, `getAIRouteDefinitions`,
`scanToolsets`, `scanTools`,
`buildToolSet`, `toolApprovalOf`, `mergeAIConfiguration`, `aiConfigurationOf`, `withDefaults`,
`buildProvider`, `capabilitiesOf`, `verifyRouteCapabilities`, `normalizePath`, `getAIRoutePath`,
`reportError`, `statusOf`, `isStreamResult`, `pipeStream`, `chunkStream`, `createAIRouteHandler`

**Classes** — `AiEngine`, `AiModelRegistry`, `AiToolScope`, `AiUsageTracker`

**Interfaces** — `AIServerConfig`, `AiProviderDescriptor`, `AiCapabilities`, `AiLimits`,
`AiChatOptions`, `AiRequestContext`, `AiToolDefinition`, `AiUsageRecord`, `AiDiagnostic`,
`AiStreamInput`, `AIModuleRecord`, `AIRouteDefinition` (a resty `RouteDescriptor` with optional
`protocol` and `documentation` fields)

## Notes for maintainers

- **The SDK is ESM only.** `ai@7` ships no CommonJS build. Node 26 loads it through `require`
  natively, which is why the package can stay CommonJS like the rest of the monorepo - but jest
  cannot, so `jest-runner.json` transforms `ai`, `@ai-sdk/*`, `@workflow` and `zod` with
  `babel-jest` instead. Without that, every suite fails with `Must use import to load ES Module`.
- **Specs never touch a network.** The SDK test doubles live behind `ai/test`, which the CommonJS
  resolution does not see, so they are reached with `require("ai/test")`.
- **A stream spec must end its response.** A response left open hangs jest instead of failing it.
- `packages/resty-ai/src/server/server-spec.ts` is the executable reference for this README: every
  snippet above is the shape that spec boots, `MiddlewareApp` and the chain it declares included.