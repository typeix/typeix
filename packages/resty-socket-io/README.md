<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# @typeix/resty-socket-io

[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

Socket.IO support for the [resty](../resty) framework. Each connection gets a dedicated controller instance created
from a child injector, and that instance is destroyed when the connection closes.

## Requirements

- Node.js `^26.0.0`
- `@typeix/resty` `^9.0.0`
- `socket.io` as a peer dependency

## Installing

```bash
npm i @typeix/resty-socket-io socket.io
```

## Usage

`pipeWebSocket` follows the same convention as the other resty extensions: it must run **after** `pipeServer`, because
it reads the module injector that `pipeServer` stored on the root module class.

```ts
import {createServer} from "http";
import {pipeServer, Inject, Logger, RootModule} from "@typeix/resty";
import {pipeWebSocket, SocketIOController, Subscribe, Args, Arg, Socket} from "@typeix/resty-socket-io";

@SocketIOController({
  socketOptions: {
    path: "/socket.io"
  }
})
class ChatController {
  @Inject() logger: Logger;
  @Inject() socket: Socket;

  @Subscribe("message")
  onMessage(@Args() payload: unknown[]) {
    this.socket.emit("message", payload);
  }

  @Subscribe("disconnect")
  onDisconnect(@Arg() reason: unknown) {
    this.logger.info(`client left: ${reason}`);
  }
}

@RootModule({shared_providers: [], controllers: [ChatController]})
class Application {}

async function bootstrap() {
  const server = createServer();
  await pipeServer(server, Application);
  await pipeWebSocket(server, Application);
  server.listen(3000);
}

bootstrap();
```

## Decorators

| Decorator | Level | Purpose |
|---|---|---|
| `@SocketIOController({socketOptions})` | class | declare a Socket.IO controller |
| `@Subscribe(event, namespace?)` | method | handle an incoming event, `namespace` defaults to `"/"` |
| `@Args()` | parameter | inject every event argument |
| `@Arg()` | parameter | inject the event body |

`@Inject()` works as usual, so `socket`, `logger` and any provider in the module graph are injectable.

Socket.IO middleware is implemented by a class matching the `Middleware` interface (`use(socket, next)`); the package
exports `Middleware` and `MiddlewareClass` as types.

## Lifecycle

- **One controller instance per connection**, created from a child injector and destroyed on disconnect, so
  per-connection state on the controller is safe.
- **`pipeWebSocket` stores nothing on the sealed root module class.** Its own state is keyed by that class, which is
  what allows it to run after `pipeServer`.
- **Per-controller registration is logged at `debug` level**, not `info`.

## Exported types

The Socket.IO types you normally need are re-exported, so a single import works:

`Socket`, `DisconnectReason`, `ServerOptions`, `Namespace`, `BroadcastOperator`, `RemoteSocket`.

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty-socket-io
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
