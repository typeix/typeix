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
| `@WebSocketController({socketOptions})` | class | declare a websocket controller, `socketOptions.path` is the endpoint |
| `@Subscribe(event)` | method | handle an incoming event |
| `@Args()` | parameter | inject every event argument |
| `@Arg()` | parameter | inject the event body |

`@Inject()` works as usual, so `socket`, `request`, `logger` and any provider in the module graph are injectable. A
controller may also implement `IAfterConstruct` to run code once the instance exists.

## Lifecycle

- **One controller instance per connection**, created from a child injector and destroyed when the connection closes,
  so per-connection state on the controller is safe.
- **`pipeWebSocket` must run after `pipeServer`**, because it reads the module injector stored on the root module class.
  It keeps its own state keyed by that class, so it never writes to the sealed module.
- **Per-controller registration is logged at `debug` level**, not `info`.

The package re-exports the `ws` `WebSocket` type so a single import is enough.

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty-ws
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
