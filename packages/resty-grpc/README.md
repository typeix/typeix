<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# @typeix/resty-grpc

[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

gRPC for the resty framework, with typeix dependency injection, decorators and interceptors.

Write a `.proto` and a controller. `@grpc/grpc-js` owns the protocol — framing, TLS, deadlines,
cancellation, compression — and this package owns the integration: controllers discovered from the
module graph, one injector per call, and every rpc validated against the descriptor before the port
opens.

## Requirements

- Node.js `^26.0.0`
- `@typeix/resty` `^9.4.0`

## Installing

```bash
npm i @typeix/resty-grpc
```

`@grpc/grpc-js` and `@grpc/proto-loader` come with it.

## Quick start

`proto/hello.proto`

```proto
syntax = "proto3";
package hello;

service HelloService {
  rpc SayHello (HelloRequest) returns (HelloReply);
}

message HelloRequest {
  string name = 1;
}

message HelloReply {
  string message = 1;
}
```

`src/greeter.controller.ts`

```ts
import {Inject} from "@typeix/resty";
import {GrpcController, GrpcMessage, Unary} from "@typeix/resty-grpc";

export interface HelloRequest {
  name: string;
}

export interface HelloReply {
  message: string;
}

@GrpcController({service: "hello.HelloService"})
export class GreeterController {
  @Inject() greeting: GreetingService;

  @Unary()
  async sayHello(@GrpcMessage() request: HelloRequest): Promise<HelloReply> {
    return {message: this.greeting.for(request.name)};
  }
}
```

`src/main.ts`

```ts
import {RootModule} from "@typeix/resty";
import {GrpcConfiguration, grpcServer, pipeGrpc} from "@typeix/resty-grpc";

@GrpcConfiguration({
  protoPath: ["proto/**/*.proto"],
  credentials: {mode: "insecure"}     // local development; TLS in production
})
@RootModule({
  shared_providers: [GreetingService],   // one instance for the application
  controllers: [GreeterController]
})
class Application {}

const server = grpcServer();
const {port} = await pipeGrpc(server, Application);
console.log(`gRPC listening on ${port}`);
```

```bash
grpcurl -plaintext -d '{"name":"ada"}' localhost:50051 hello.HelloService/SayHello
# { "message": "Hello, ada" }
```

There is no `protoLoader.loadSync`, no `server.addService`, no message encoder in your code.

## REST and gRPC in one process

`pipeServer` first, then `pipeGrpc`. They share one module graph, so a service is a singleton for
both transports:

```ts
import {createServer} from "http";
import {pipeServer, RootModule} from "@typeix/resty";
import {GrpcConfiguration, grpcServer, pipeGrpc} from "@typeix/resty-grpc";

@GrpcConfiguration({protoPath: ["proto/**/*.proto"], health: true, reflection: true})
@RootModule({
  shared_providers: [Database, GreetingService],
  controllers: [GreeterController, ArticlesController]   // gRPC and REST side by side
})
class Application {}

const http = createServer();
const grpc = grpcServer();

await pipeServer(http, Application);      // builds the module injector
const {port} = await pipeGrpc(grpc, Application);

http.listen(3000);
```

A gRPC-only service skips `pipeServer` entirely — `pipeGrpc` builds the injector itself through
`createModuleInjector`. That is why `@typeix/resty` exports it since 9.5.0.

## The four rpc shapes

`proto/vault.proto`

```proto
syntax = "proto3";
package vault;

service VaultService {
  rpc Stats    (StatsRequest)    returns (StatsReply);
  rpc Upload   (stream Chunk)    returns (UploadReply);
  rpc Download (DownloadRequest) returns (stream Chunk);
  rpc Sync     (stream Change)   returns (stream Change);
}
```

```ts
import {Inject, Logger} from "@typeix/resty";
import {
  BidiStream, ClientStream, GrpcCall, GrpcController, GrpcMessage, GrpcMessages,
  ServerStream, Unary
} from "@typeix/resty-grpc";

@GrpcController({service: "vault.VaultService"})
export class VaultController {
  @Inject() logger: Logger;
  @Inject() vault: VaultService;

  /** unary — one request, one response */
  @Unary()
  async stats(@GrpcMessage() request: StatsRequest): Promise<StatsReply> {
    return this.vault.stats();
  }

  /** client streaming — an AsyncIterable, so a large upload is never held in memory */
  @ClientStream()
  async upload(@GrpcMessages() chunks: AsyncIterable<Chunk>): Promise<UploadReply> {
    let size = 0;
    for await (const chunk of chunks) {
      size += await this.vault.append(chunk.data);
    }
    return {id: this.vault.lastId(), size};
  }

  /** server streaming — return an AsyncIterable and the binder writes it item by item */
  @ServerStream()
  async *download(@GrpcMessage() request: DownloadRequest): AsyncIterable<Chunk> {
    for await (const data of this.vault.read(request.id)) {
      yield {data};
    }
  }

  /** bidirectional — take the call for trailers, cancellation or manual flow control */
  @BidiStream()
  sync(@GrpcCall() call: ServerDuplexStream<Change, Change>): void {
    call.on("data", async (change: Change) => {
      await this.vault.apply(change);
      call.write(change);
    });
    call.on("end", () => call.end());
    call.on("error", error => this.logger.error({message: "sync failed", error: error.message}));
  }
}
```

| Shape | Parameter | Return | Binder behaviour |
|---|---|---|---|
| `@Unary` | `@GrpcMessage()` | value or `Promise` | awaits, sends one reply |
| `@ClientStream` | `@GrpcMessages()` | value or `Promise` | hands you the stream, sends one reply |
| `@ServerStream` | `@GrpcMessage()` | value, `Promise` or `AsyncIterable` | writes each item, ends after the last |
| `@BidiStream` | `@GrpcCall()` | `void` | hands you the duplex call; you own it |

A thrown error mid-iteration keeps the items already sent and then sets the status — a gRPC client
sees partial results plus the error, which is what it expects from a stream.

### Inference, instead of a decorator per rpc

For a proto with many rpcs, `inferMethods: true` binds a method that carries **no** shape decorator,
by name — the descriptor already says which rpcs are streaming:

```ts
@GrpcConfiguration({protoPath: ["proto/*.proto"], inferMethods: true, partialServices: true})
@RootModule({shared_providers: [], controllers: [VaultController]})
class Application {}

@GrpcController({service: "vault.VaultService"})
export class VaultController {
  /** no decorator: the descriptor says this is unary */
  async stats(@GrpcMessage() request: StatsRequest): Promise<StatsReply> {
    return this.vault.stats();
  }
}
```

Inference only **binds an existing method**, never invents one: an rpc with no matching method is
still a boot error unless `partialServices` is set. A decorated handler wins, so both styles can live
in one controller.

### Naming

An rpc named `SayHello` is matched by a handler named `sayHello`. Matching normalises case and
separators, so `say_hello` works too — one controller body serves a `keepCase` proto and a generated
interface without renaming methods. A decorator argument overrides when the names genuinely differ:

```ts
@Unary("SayHello")
greet(@GrpcMessage() request: HelloRequest): HelloReply {
  return {message: `Hello, ${request.name}`};
}
```

## Dependency injection

| Declared in | Lifetime | Typical use |
|---|---|---|
| `shared_providers` (any module, usually the root) | one per process | database pool, configuration, cache client |
| `@GrpcController({providers: [...]})` | one per **call** | request-scoped helpers |
| `@Inject()` in the controller | follows the above | anything you need |

A controller instance is created **per call**, not per connection: gRPC multiplexes many calls over
one socket, so per-connection state would be shared between unrelated callers. That is the one place
this differs from `resty-ws` and `resty-stomp`.

```ts
@GrpcController({
  service: "vault.VaultService",
  providers: [UploadSession]          // fresh per call
})
export class VaultController {
  @Inject() session: UploadSession;   // safe to mutate: only this call sees it
  @Inject() pool: DatabasePool;       // singleton from shared_providers
}
```

`IAfterConstruct` runs per call, which is where per-call state belongs:

```ts
@GrpcController({service: "vault.VaultService"})
export class VaultController implements IAfterConstruct {
  @Inject() metadata: Metadata;
  @Inject() logger: Logger;

  private requestId: string;

  afterConstruct(): void {
    this.requestId = this.metadata.get("x-request-id")[0]?.toString() ?? randomUUID();
  }

  @Unary()
  async stats(@GrpcMessage() request: StatsRequest): Promise<StatsReply> {
    this.logger.debug(`${this.requestId} stats`);
    return this.vault.stats();
  }
}
```

## Parameters

| Decorator | Injects | Available on |
|---|---|---|
| `@GrpcMessage()` | the decoded request message | unary, server-stream |
| `@GrpcMessages()` | `AsyncIterable<Request>` | client-stream, bidi |
| `@GrpcMetadata()` | the `Metadata` object | all |
| `@GrpcMetadataValue(name)` | `string \| Buffer \| undefined` | all |
| `@GrpcCall()` | the grpc-js call | all |
| `@GrpcMethod()` | the resolved rpc (`path`, stream pair) | all |
| `@GrpcDeadline()` | an `AbortSignal` for cancellation | all |

A parameter **without** a decorator resolves by its declared type, so a service is injected by
writing `logger: Logger`.

## Errors and status

Throw `GrpcError` for anything the caller should act on. Anything else is treated as a bug, and the
client receives `UNKNOWN` with the message replaced:

```ts
import {status} from "@grpc/grpc-js";
import {GrpcError} from "@typeix/resty-grpc";

@Unary()
async get(@GrpcMessage() request: GetRequest): Promise<GetReply> {
  const file = await this.vault.find(request.id);
  if (file === null) {
    throw new GrpcError(status.NOT_FOUND, `no file with id ${request.id}`);
  }
  return file;
}
```

| You do | Client receives |
|---|---|
| `throw new GrpcError(status.NOT_FOUND, "msg")` | `NOT_FOUND`, message intact |
| `throw new Error("db refused 10.0.0.4")` | `UNKNOWN`, message **replaced** (`errorMasking: "status"`) |
| same, `errorMasking: "message"` | `UNKNOWN`, message kept |
| same, `errorMasking: "full"` | `UNKNOWN`, message kept, stack as details |
| throw before the first stream write | that status, no items |
| throw after some items | items already sent, then the status |
| no handler for the rpc, `partialServices` | `UNIMPLEMENTED` (12) |

The default masking exists for the same reason as `maskErrors` in `resty-graphql`: an uncaught
exception should not hand a caller a stack trace or an internal hostname.

## Metadata and deadlines

```ts
@Unary()
async sayHello(
  @GrpcMessage() request: HelloRequest,
  @GrpcMetadata() metadata: Metadata,
  @GrpcMetadataValue("authorization") authorization: string | undefined,
  @GrpcMetadataValue("x-tenant") tenant: string | undefined     // undefined when absent
): Promise<HelloReply> {
  metadata.get("user-agent");
  return this.greeting.for(request.name, {tenant});
}

@Unary()
async stats(@GrpcCall() call: ServerUnaryCall<StatsRequest, StatsReply>): Promise<StatsReply> {
  /** `Metadata#set` returns void, so build it first */
  const headers = new Metadata();
  headers.set("x-cache", "miss");
  call.sendMetadata(headers);
  return this.vault.stats();
}
```

`@GrpcDeadline()` gives an `AbortSignal` so work stops when the caller has already given up:

```ts
@Unary()
async report(
  @GrpcDeadline() signal: AbortSignal,
  @GrpcMessage() request: ReportRequest
): Promise<ReportReply> {
  for (const shard of request.shards) {
    if (signal.aborted) {
      throw new GrpcError(status.CANCELLED, "client gave up");
    }
    await this.vault.scan(shard);
  }
  return this.vault.summary();
}
```

## Interceptors

An interceptor wraps one rpc. It runs **before** the controller is built, so it can refuse a call
without paying for the instance, and it can replace the reply:

```ts
import {GrpcInterceptor} from "@typeix/resty-grpc";

export const timing: GrpcInterceptor = async (context, next) => {
  const started = Date.now();
  try {
    return await next();
  } finally {
    logger.debug(`${context.path} took ${Date.now() - started}ms`);
  }
};
```

Pass them per controller, or application wide through the pipe:

```ts
@GrpcController({
  service: "vault.VaultService",
  interceptors: [timing]          // runs for every rpc of this controller
})
export class VaultController {}
```

```ts
await pipeGrpc(grpcServer(), Application, {interceptors: [audit]});   // app wide
```

Order is application wide first, then the controller's — the same order resty uses for an http
request, so the two pipelines read the same way.

The two transports do **not** share interceptor instances, though. An http interceptor is a class
implementing `RequestInterceptor.invoke(request)` over `{handler, injector, route, request,
response, args}`; a gRPC one is a function `(context, next)` over `{path, rpc, metadata, call}`.
What carries over is the ordering and the around-middleware shape, not the code. For security there
is a real bridge — see [Security](#security) — and for anything else write one interceptor per
transport.

`context` carries `path` (`/vault.VaultService/Stats`), `rpc` (`Stats`), `metadata` and the grpc-js
call. Throwing refuses the call, and the thrown value goes through the same status mapping as a
handler throw — so `throw new GrpcError(status.PERMISSION_DENIED, "nope")` reaches the client intact.
Returning a value replaces the reply, which is how a cache interceptor works.

## Security

`@typeix/resty-security` owns the rule grammar, the identity model and the authenticator. This
package adds the transport adapter — metadata instead of headers, a gRPC status instead of an http
code — so a rule written for HTTP transfers unchanged.

### One rule list for both transports

When the root module carries `@SecurityConfiguration`, `pipeGrpc` applies **those same rules** to
the gRPC port. The controller declares nothing about security:

```ts
@SecurityConfiguration({
  guards: guards => guards.anyRequest("identified()"),
  authenticator: (authenticator: DefaultAuthenticator) => authenticator
    .add(new LoginChecker(store, new ScryptPasswordHasher()))
})
@GrpcConfiguration({protoPath: ["proto/*.proto"]})
@RootModule({shared_providers: [DefaultAuthenticator, UsersStore], controllers: [VaultController]})
class Application {}
```

The authenticator is the same instance the http chain uses, read off the module injector, so a token
verified for REST is verified for gRPC. Only the rules and the credential source carry over: `cors`,
`csrf`, `challengeMessage` and `guestFactory` are http only and are **not** applied, because a gRPC
call has no origin, no cookie jar and no redirect to challenge.

Set `security: false` to leave the port to the controllers, or pass credential overrides:

```ts
await pipeGrpc(grpcServer(), Application, {security: {tokenHeader: "x-token", tokenPrefix: "Token "}});
```

`securityBridge(Class, injector, options?)` is the same thing as a function, for building the
interceptor by hand. It returns `undefined` when the root module declares no rules. When rules *are*
declared but the authenticator cannot be resolved, boot fails and names both ways out rather than
answering every call as a guest.

### A rule on one controller

```ts
import {guard} from "@typeix/resty-grpc";

@GrpcController({
  service: "vault.VaultService",
  interceptors: [guard("inGrant('ADMIN')")]
})
export class VaultController {}
```

A rule list, built the way `@SecurityConfiguration` builds it:

```ts
@GrpcController({
  service: "vault.VaultService",
  interceptors: [buildGuard(guards => guards
    .anyRequest("identified()")
  )]
})
export class VaultController {}
```

The credential comes from the `authorization` metadata, `Bearer <token>` by default — configurable:

```ts
guard("may('vault:write')", {
  tokenHeader: "x-token",
  tokenPrefix: "Token ",
  authenticator: () => authenticator     // or a DefaultAuthenticator directly
})
```

Without an `authenticator` the caller is a **guest**, the same choice the HTTP chain makes: a rule
that only needs `guest()` keeps working, and `identified()` answers false.

`@typeix/resty-security` is a regular dependency, because `src/index.ts` re-exports `guard` — importing
this package loads it. A service that never calls `guard` still gets it installed; a service that does
call it needs nothing extra.

### What a rule sees

| Rule symbol | gRPC value |
|---|---|
| `path` | the rpc path, `/vault.VaultService/Stats` |
| `method` | always `"POST"`, because every rpc is a POST on the wire |
| `header('x-tenant')` | the metadata entry, case-insensitive |
| `identity.*`, `inGrant`, `may` | from the authenticator, as on HTTP |

### Denials in gRPC terms

| Caller | Status |
|---|---|
| anonymous, denied | `UNAUTHENTICATED` (16) |
| identified, denied | `PERMISSION_DENIED` (7) |

That is the 401/403 split the HTTP chain makes. A malformed rule fails when the module **loads**,
with the same `unknown rule function …` an HTTP rule produces.

`@typeix/resty-security` is a regular dependency, so `guard` is available from the same import as
everything else.

## Deadlines and cancellation

`@GrpcDeadline()` gives an `AbortSignal` that fires on **either** event — a client cancelling, or the
deadline passing:

```ts
@Unary()
async report(@GrpcDeadline() signal: AbortSignal, @GrpcMessage() request: ReportRequest): Promise<ReportReply> {
  for (const shard of request.shards) {
    if (signal.aborted) {
      throw new GrpcError(status.CANCELLED, "client gave up");
    }
    await this.vault.scan(shard);
  }
  return this.vault.summary();
}
```

Both halves matter. Cancellation is an event grpc-js emits; a deadline is a timestamp the **server**
has to watch, so this package sets a timer for it. Without that timer a handler keeps working after
the client has given up — the client sees `DEADLINE_EXCEEDED` while the server burns the work anyway.

A server-streaming handler that checks the signal stops writing when the client cancels, which is
what keeps a long stream from running to completion for nobody.

## Configuration

Declared on the root module, like `@SwaggerConfiguration` and `@StompConfiguration`. `pipeGrpc`'s
third argument wins per key.

```ts
@GrpcConfiguration({
  protoPath: ["proto/**/*.proto"],
  loader: {keepCase: true, longs: String, enums: String, defaults: true, oneofs: true},
  credentials: {
    mode: "tls",
    key: readFileSync("certs/server.key"),
    cert: readFileSync("certs/server.crt"),
    checkClientCertificate: true
  },
  maxReceiveMessageLength: 8 * 1024 * 1024,
  maxSendMessageLength: 8 * 1024 * 1024,
  keepalive: {timeMs: 10_000, timeoutMs: 5_000, permitWithoutCalls: true},
  health: true,
  reflection: true,
  errorMasking: "status",
  partialServices: false
})
@RootModule({shared_providers: [VaultService], controllers: [VaultController]})
class Application {}
```

| Option | Type | Default | Notes |
|---|---|---|---|
| `protoPath` | `string \| Array<string>` | **required** | globs resolved from `process.cwd()` |
| `loader` | proto-loader options | `keepCase: true, longs: String, enums: String, defaults: true, oneofs: true` | see below |
| `credentials` | `{mode: "insecure"}` or `{mode: "tls", key, cert, rootCert?, checkClientCertificate?}` | `insecure` | `tls` without key or cert throws at declaration |
| `maxReceiveMessageLength` | `number` | 4 MiB | exceed it and the client gets `RESOURCE_EXHAUSTED` |
| `maxSendMessageLength` | `number` | 4 MiB | |
| `maxConcurrentCallsPerConnection` | `number` | grpc-js default | backpressure per socket |
| `keepalive` | `{timeMs, timeoutMs, permitWithoutCalls}` | grpc-js defaults | behind a load balancer that drops idle connections |
| `health` | `boolean` | `true` | serves `grpc.health.v1.Health` |
| `reflection` | `boolean` | `false` | serve it and `grpcurl` works without stubs |
| `errorMasking` | `"status" \| "message" \| "full"` | `"status"` | what an unexpected throw reveals |
| `partialServices` | `boolean` | `false` | allow a service with some rpcs unimplemented |
| `inferMethods` | `boolean` | `false` | bind undecorated methods by rpc name; the descriptor decides the shape |
| `security` | `boolean \| GuardOptions` | `true` | apply the `@SecurityConfiguration` rules to this port |

`pipeGrpc` also takes the listener address and application wide interceptors:

| `pipeGrpc` option | Default | Notes |
|---|---|---|
| `host` | `0.0.0.0` | address to bind |
| `port` | `0` | `0` lets the OS choose, which is what a test wants |
| `interceptors` | – | `Array<GrpcInterceptor>`, run before every controller's own |

### Loader defaults

`longs: String` is the one that surprises people: `int64` arrives as a string, because a `Long`
object serializes to `{low, high, unsigned}` in JSON, which no client expects. `keepCase: true` keeps
the field names the proto declares — switching it later renames every field, so decide once.

### Transport options need `grpcServer`

`maxReceiveMessageLength` and `keepalive` reach `@grpc/grpc-js` through the **`Server` constructor**,
and `Server` has no `setOptions`. Create the server with `grpcServer` and they take effect:

```ts
const server = grpcServer({maxReceiveMessageLength: 8 * 1024 * 1024});
await pipeGrpc(server, Application);
```

Passing those options to a server built with `new Server()` is a boot error naming the option and the
fix, rather than a limit that silently does nothing.

## Boot errors

Every rpc is validated against the descriptor **before the port opens**:

```text
@GrpcController: service "vault.Vault" is not in the loaded protos; available: vault.VaultService
@Unary() stat on vault.VaultService: no rpc "stat"; available: Stats, Upload, Download, Sync
@ServerStream() stats: rpc Stats is unary, handler declared server-stream
service "vault.VaultService" is claimed by VaultController and BackupController
vault.VaultService.Purge has no handler; implement it, or set partialServices: true
@GrpcConfiguration: protoPath matched no files: ["proto/*.proto"]
@GrpcConfiguration: credentials mode "tls" needs key and cert
```

## Telemetry

When a telemetry provider is published under the `TELEMETRY` token, each RPC produces a span:

| Span | Kind | Attributes |
|---|---|---|
| `grpc <service>/<method>` | `server` | `rpc.system: "grpc"`, `rpc.service`, `rpc.method`, `typeix.grpc.controller` |

The span wraps the interceptor chain, the per-call child injector and the handler. Handler and interceptor errors are
recorded and rethrown unchanged; the span always ends. No provider means no spans.

## Operations

Health, ready for a Kubernetes probe, is on by default. It speaks real protobuf from the
`grpc.health.v1.Health` definition shipped with this package, so any standard client can call it:

```bash
grpcurl -plaintext -d '{"service":""}' localhost:50051 grpc.health.v1.Health/Check
# { "status": "SERVING" }
```

`pipeGrpc` returns a handle, so a drain can report itself:

```ts
const {port, health} = await pipeGrpc(server, Application);

process.on("SIGTERM", async () => {
  health?.setStatus("NOT_SERVING");      // probes stop sending traffic
  await shutdownGrpc(server, {timeoutMs: 10_000});
});
```

A `Watch` stream follows `setStatus`, which is what a client uses to wait for readiness.

Reflection, with `reflection: true`, so no stubs are needed:

```bash
grpcurl -plaintext localhost:50051 list
grpcurl -plaintext localhost:50051 describe vault.VaultService
```

Reflection is served by `@grpc/reflection`, an **optional** dependency. Asking for it without the
package installed is a boot error naming the package, not a module-not-found stack.

!!! note "Health is not listed by reflection"

    `ReflectionService` indexes the **application's** package definition. The health service is
    registered from its own proto, so `grpcurl list` shows your services but not
    `grpc.health.v1.Health`. A probe calls `grpc.health.v1.Health/Check` by name, which does not need
    discovery.

Graceful shutdown drains in-flight calls and then forces:

```ts
process.on("SIGTERM", async () => {
  await shutdownGrpc(grpc, {timeoutMs: 10_000});
  http.close();
});
```

## Project layout

```text
project/
  proto/
    hello.proto
    vault.proto
  src/
    greeter.controller.ts
    vault.controller.ts
    greeting.service.ts
    vault.service.ts
    vault.module.ts
    main.ts
```

A feature that owns its services is a module:

```ts
import {Module} from "@typeix/resty";

@Module({providers: [VaultService], controllers: [VaultController]})
export class VaultModule {}
```

```ts
@RootModule({shared_providers: [Database], imports: [VaultModule], controllers: [GreeterController]})
class Application {}
```

Controllers are discovered from the whole module graph, so an imported module's controllers are
mounted too — the same rule as REST.

## Client

A Node client for testing, using the same proto:

```ts
import {credentials, loadPackageDefinition} from "@grpc/grpc-js";
import {loadSync} from "@grpc/proto-loader";

const definition = loadSync("proto/hello.proto", {keepCase: true, longs: String, enums: String, defaults: true});
const pkg: any = loadPackageDefinition(definition);
const client = new pkg.hello.HelloService("localhost:50051", credentials.createInsecure());

client.SayHello({name: "ada"}, (error: any, reply: any) => {
  if (error) {
    throw error;
  }
  console.log(reply.message);       // "Hello, ada"
});
```

## Exports

| Export | Kind | Purpose |
|---|---|---|
| `pipeGrpc(server, Class, config?)` | function | mount every `@GrpcController`, returns `{moduleInjector, port, protos}` |
| `grpcServer(config?)` | function | a `Server` carrying the configured transport options |
| `serverOptions(config)` | function | the option object, for a server you build yourself |
| `shutdownGrpc(server, options?)` | function | drain, then force |
| `GrpcConfiguration`, `GrpcConfig`, `grpcConfigurationOf`, `mergeGrpcConfiguration` | decorator / types | transport configuration |
| `@GrpcController`, `GrpcControllerOptions` | decorator / type | controller and its service |
| `@Unary`, `@ServerStream`, `@ClientStream`, `@BidiStream` | decorator | the four rpc shapes |
| `@GrpcMessage`, `@GrpcMessages`, `@GrpcMetadata`, `@GrpcMetadataValue`, `@GrpcCall`, `@GrpcMethod`, `@GrpcDeadline` | decorator | parameters |
| `GrpcError` | class | an error the caller should act on |
| `toStatus`, `ErrorMasking` | function / type | status mapping and masking |
| `GrpcInterceptor`, `CallContext`, `applyInterceptors` | type / function | the per-rpc interceptor |
| `registerHealth`, `HealthHandle` | function / type | the `grpc.health.v1.Health` service |
| `guard`, `buildGuard`, `guardsFrom`, `credentialOf`, `guardScope` | function | rules from `@typeix/resty-security` |
| `securityBridge` | function | the interceptor `@SecurityConfiguration` implies, for one port |
| `loadProtos`, `resolveProtoFiles`, `indexServices`, `DEFAULT_LOADER_OPTIONS` | function / const | proto loading, once at boot |
| `getGrpcDefinitions`, `validateDefinitions` | function | discovery and boot validation |
| `buildServiceImplementation`, `scopeProviders`, `resolveArguments` | function | the binder, for a custom transport or a test |

## Limits

| Not supported in v1 | Why |
|---|---|
| gRPC-Web (browser) | needs framing translation or Envoy |
| one port for REST and gRPC | grpc-js owns its listener |
| code-first schema (decorators → proto) | the `.proto` stays the source of truth |
| generated client stubs, service-to-service injection | a separate package concern |
| load balancing, retries, xDS | client-side grpc-js concerns |

**Interop is inherited, not proven.** `@grpc/grpc-js` is the reference implementation, so the wire
format is correct by construction; what this package owns — the binder, the status mapping, the
cancellation cleanup — is covered by its own specs against a real client, not against Go or Java.

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty-grpc
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
