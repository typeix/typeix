<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# @typeix/resty-ws

[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

Typeix websocket package for resty framework, each connection has dedicated controller instance and it's destroyed once connection is closed or staled.

## Requirements

- Node.js `^26.0.0`
- `@typeix/resty` `^9.0.0`
- `ws` as a peer dependency

## Installing

```bash
npm i @typeix/resty-ws ws
```

## Usage
In example below you can find basic application server starter:
```ts
@WebSocketController({
  socketOptions: {
    path: "/ws"
  }
})
class ChatController implements IAfterConstruct {

  @Inject() logger: Logger;
  @Inject() socket: WebSocket;
  @Inject() request: IncomingMessage;

  @Subscribe("message")
  onMessage(@Arg() buffer: Buffer, @Arg() isBinary: boolean, @Args() args: [RawData, boolean]) {
    this.logger.info(data.toString(), isBinary);
    this.socket.send(data.toString());
  }

  afterConstruct(): void {
    this.logger.info({
      headers: this.request.headers
    });
  }
}

@RootModule({
  shared_providers: [],
  controllers: [ChatController]
})
class Application {

}

// START SERVER
async function bootstrap() {
  const server = createServer();
  await pipeServer(server, Application);
  await pipeWebSocket(server, Application);
  server.on("error", e => console.error(e));
  server.listen(8080);
}

export default bootstrap();
```

## Decorators

| Decorator | Level | Purpose |
|---|---|---|
| `@WebSocketConfiguration({hartBeatTimeout, useSyncInjector})` | root module | transport configuration |
| `@WebSocketController({socketOptions})` | class | declare a websocket controller, `socketOptions.path` is the endpoint |
| `@Subscribe(event)` | method | handle an incoming event |
| `@Args()` | parameter | inject every event argument |
| `@Arg()` | parameter | inject the event body |

`@Inject()` works as usual, so `socket`, `request`, `logger` and any provider in the module graph are injectable. A
controller may also implement `IAfterConstruct` to run code once the instance exists.

## Configuration on the root module

Transport configuration is declared on the root module with `@WebSocketConfiguration`, the same way
`@GraphQLConfiguration`, `@GrpcConfiguration` and `@StompConfiguration` declare theirs:

```ts
@WebSocketConfiguration({hartBeatTimeout: 15000, useSyncInjector: true})
@RootModule({
  shared_providers: [],
  controllers: [ChatController]
})
class Application {

}

await pipeServer(server, Application);
await pipeWebSocket(server, Application);
```

The decorator belongs on the class passed to **both** `pipeServer` and `pipeWebSocket`. On a feature module it has no
effect, because `pipeWebSocket` only reads the root module.

| Option | Default | Description |
|---|---|---|
| `hartBeatTimeout` | `30000` | milliseconds between keep alive pings, dead clients are terminated |
| `useSyncInjector` | `false` | build connection injectors synchronously instead of asynchronously |

Values are validated when the class is defined:

```
@WebSocketConfiguration: hartBeatTimeout must be a positive integer in milliseconds, received 0
@WebSocketConfiguration: useSyncInjector must be a boolean, received "yes"
```

### The third argument

`pipeWebSocket(server, Class, config)` still takes a configuration object. It is merged **over** the decorator and
wins per key, so one call site can raise the heartbeat without the class changing:

```ts
await pipeWebSocket(server, Application, {hartBeatTimeout: 5000});
```

| Function | Purpose |
|---|---|
| `WebSocketConfiguration(config)` | declare the configuration on the root module |
| `webSocketConfigurationOf(Class)` | read what was declared, `undefined` when absent |
| `mergeWebSocketConfiguration(declared, explicit)` | combine the two, explicit wins per key |

The name carries the `WebSocket` prefix because `@typeix/resty-socket-io` exports a `pipeWebSocket` of its own and
the two configurations are not interchangeable.

## Lifecycle

- **One controller instance per connection**, created from a child injector and destroyed when the connection closes,
  so per-connection state on the controller is safe.
- **`pipeWebSocket` must run after `pipeServer`**, because it reads the module injector stored on the root module class.
  It keeps its own state keyed by that class, so it never writes to the sealed module.
- **Per-controller registration is logged at `debug` level**, not `info`.

The package re-exports the `ws` `WebSocket` type so a single import is enough.

## Telemetry

When a telemetry provider is published under the `TELEMETRY` token, WebSocket traffic produces nested spans:

| Span | Kind | Attributes |
|---|---|---|
| `ws connection` | `server` | `network.protocol.name: "ws"`, `typeix.socket.controller` |
| `ws.event <event>` | `internal`, child of the connection span | `network.protocol.name`, `typeix.socket.event`, `typeix.socket.controller` |

The connection span is started when the connection handler runs and ended on `close`; each subscribed event is wrapped
in `runInTelemetrySpan` from `@typeix/resty`, so errors from the handler are recorded on the event span and rethrown
unchanged. Without a provider no span is created and the handler runs as before.

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty-ws
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
