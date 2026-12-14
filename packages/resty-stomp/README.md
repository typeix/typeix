<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# @typeix/resty-stomp

[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

STOMP 1.2 over WebSockets for the resty framework.

Every connection gets its own controller instance in a child injector, so `@Inject()`, `IAfterConstruct` and
`Logger` behave exactly as they do for an http controller. Destinations are declared with decorators and compiled
once at boot; routing happens in process by default, or through RabbitMQ / ActiveMQ Artemis when a relay is
configured.

- **Declarative** — `@StompController` in `@RootModule({controllers})`, `@Destination("/app/chat.send")` on a method.
- **Two routers** — `StompHub` in process, or `BrokerRelay` for a real broker, same controller code.
- **Boot-time validation** — a malformed or duplicated destination fails when the class is defined.
- **Isolated** — one child injector per connection, another per frame, so headers never leak between handlers.

## Requirements

- Node.js `^26.0.0`
- `@typeix/resty` `^9.2.0`

## Installing

```bash
npm i @typeix/resty-stomp
```

`ws` is a dependency; nothing else is pulled in unless you point the relay at a WebSocket broker.

## Quick start

```ts
import {createServer} from "http";
import {Inject, Logger, pipeServer, RootModule} from "@typeix/resty";
import {
  Destination, Frame, FrameBody, FrameHeader, FrameHeaders, FrameParam, OnConnect, OnDisconnect,
  OnSubscribe, StompConfiguration, StompController, StompHub, StompLink, StompFrame, pipeStomp
} from "@typeix/resty-stomp";

@StompController({path: "/stomp"})
class ChatStompController {
  @Inject() link: StompLink;
  @Inject() hub: StompHub;
  @Inject() logger: Logger;

  /** the return value becomes the session attributes */
  @OnConnect()
  connect(@FrameHeaders() headers: Record<string, string>): object {
    return {user: headers.login ?? "guest"};
  }

  /** publish to a topic: every subscriber of `/topic/chat` receives it */
  @Destination("/app/chat.send")
  send(@FrameBody("utf8") text: string, @FrameHeader("receipt") receipt?: string): void {
    this.logger.debug(`message from ${this.link.attributes.user}`);
    this.link.send("/topic/chat", {from: this.link.attributes.user, text});
  }

  /** the destination itself is matched with a capture */
  @Destination("/app/rooms/<room>/messages")
  room(@FrameParam("room") room: string, @FrameBody("utf8") text: string): void {
    this.hub.publish(`/topic/room.${room}`, {room, text});
  }

  /** a queue retains a message until a subscriber acknowledges it */
  @Destination("/app/jobs.submit")
  submit(@FrameBody("utf8") work: string): void {
    this.hub.publish("/queue/jobs", work);
  }

  /** refuse a subscription before it is registered */
  @OnSubscribe("/topic/private/**")
  guard(@FrameHeader("login") login: string): boolean {
    return login === "admin";
  }

  @OnDisconnect()
  bye(): void {
    this.logger.debug(`closed ${this.link.id}`);
  }
}

/** transport options live next to the application's other declarations */
@StompConfiguration({path: "/stomp", maxFrameSize: 512 * 1024, heartbeat: [10000, 10000]})
@RootModule({shared_providers: [], controllers: [ChatStompController]})
class Application {
}

async function bootstrap() {
  const server = createServer();
  await pipeServer(server, Application);
  await pipeStomp(server, Application);      // no options: they come from the decorator
  server.listen(3000);
}

bootstrap();
```

The bootstrap keeps the familiar shape: `pipeServer` first, then the transport, exactly like `pipeWebSocket`.
Calling `pipeStomp` before `pipeServer` throws
`Rest application server must be initialized, please use await pipeServer(server, Application) first`.

## Client

Any STOMP 1.0–1.2 client works. With [`@stomp/stompjs`](https://github.com/stomp-js/stompjs):

```ts
import {Client} from "@stomp/stompjs";

const client = new Client({
  brokerURL: "ws://localhost:3000/stomp",
  reconnectDelay: 5000,
  heartbeatIncoming: 10000,
  heartbeatOutgoing: 10000
});

client.onConnect = () => {
  client.subscribe("/topic/chat", message => console.log(message.body));

  client.publish({
    destination: "/app/chat.send",
    body: "hello",
    headers: {receipt: "r-1"}
  });

  /** a queue subscription with explicit acknowledgement */
  client.subscribe("/queue/jobs", message => {
    doWork(message.body);
    client.ack(message);
  }, {ack: "client-individual"});
};

client.activate();
```

With plain frames — useful in tests, or from a non-JavaScript client:

```ts
const socket = new WebSocket("ws://localhost:3000/stomp");
socket.onopen = () => socket.send("CONNECT\naccept-version:1.2\nhost:localhost\n\n\u0000");
socket.send("SUBSCRIBE\nid:sub-0\ndestination:/topic/chat\nack:auto\n\n\u0000");
socket.send("SEND\ndestination:/app/chat.send\nreceipt:r-1\ncontent-length:5\n\nhello\u0000");
```

## Decorators

### `@StompController(options)`

Class-level. The class is listed in `@RootModule({controllers})` like any other controller.

| Option | Type | Default | Description |
|---|---|---|---|
| `path` | `string` | `/stomp` | WebSocket path this controller listens on; must be unique per server |
| `providers` | `Array<IProvider \| Function>` | `[]` | per connection providers, resolved in the child injector next to `StompLink` |
| `socketOptions` | `SocketOptions` | – | forwarded to the underlying `WebSocketServer` |
| `maxFrameSize` | `number` | 1 MiB | largest frame accepted, including one that never terminates |
| `heartbeat` | `[number, number]` | `[0, 0]` | `cx,cy` offered to the client, in milliseconds |

```ts
@StompController({
  path: "/live",
  maxFrameSize: 256 * 1024,
  socketOptions: {maxPayload: 256 * 1024, perMessageDeflate: false},
  providers: [PresenceService]
})
class LiveStompController {
  @Inject() presence: PresenceService;
  @Inject() link: StompLink;
}
```

Two controllers may share one http server as long as their `path` differs:

```ts
@StompController({path: "/chat"})   class ChatStompController {}
@StompController({path: "/admin"})  class AdminStompController {}

await pipeStomp(server, Application);   // both are mounted, routed by path
```

### Handler decorators

| Decorator | Purpose |
|---|---|
| `@Destination(pattern)` | handle a `SEND` for a destination |
| `@OnConnect()` | after `CONNECT` is accepted, before `CONNECTED` is written |
| `@OnDisconnect()` | on `DISCONNECT` and on a dropped socket, before the injector is destroyed |
| `@OnStompError()` | a protocol error was raised; the connection is answered with `ERROR` and closed |
| `@OnSubscribe(pattern?)` | before a subscription is registered; return `false` to refuse it |
| `@OnUnsubscribe(pattern?)` | after a subscription is removed |

```ts
@Destination("/app/chat.send")                 // exact destination
send(@FrameBody("utf8") text: string): void {}

@Destination("/app/rooms/<room>/messages")     // one capture
room(@FrameParam("room") room: string): void {}

@OnConnect()                                    // session attributes
connect(@FrameHeaders() headers: Record<string, string>): object { return {user: headers.login}; }

@OnStompError()                                 // observe a protocol failure
failed(error: Error): void { this.logger.error(error.message); }

@OnSubscribe("/topic/private/**")               // refuse a subscription
guard(@FrameHeader("login") login: string): boolean { return login === "admin"; }
```

The dispatcher calls handlers with `this` bound to the controller instance and awaits the return value, so an
`async` handler is fine and its rejection becomes an `ERROR` frame.

### Parameter decorators

| Decorator | Injects | Notes |
|---|---|---|
| `@FrameBody()` | `Buffer` | lossless, the right choice for a binary body |
| `@FrameBody("utf8")` | `string` | any Node `BufferEncoding` works, decoded from the raw body |
| `@FrameHeaders()` | `Record<string, string>` | every header, first value winning for a repeated one |
| `@FrameHeader(name)` | `string \| undefined` | `undefined` when the client did not send it |
| `@FrameParam(name)` | `string \| undefined` | a `<name>` capture from the destination |
| `@Frame()` | `StompFrame` | the frame itself, for `link.reply()` and `link.receipt()` |

Resolution follows resty's rules: a decorated parameter names a token the frame injector provides, and a
parameter **without** a decorator resolves by its declared type — which is how a service is injected into a handler:

```ts
@Destination("/app/report")
async report(
  @FrameBody("utf8") body: string,
  @FrameHeader("receipt") receipt: string | undefined,
  @Inject() reports: ReportService          // by declared type
): Promise<void> {
  await this.reports.create(body);
}
```

`@FrameHeader` and `@FrameParam` are optional by design: a missing header yields `undefined` instead of failing the
whole dispatch. Everything else stays strict, so a missing service is still an error.

## Destinations

Patterns are compiled once, at boot. A malformed pattern fails when the class is defined, not when a client connects.

| Pattern | Matches |
|---|---|
| `/app/chat.send` | exactly that destination |
| `/topic/*` | one segment: `/topic/chat`, not `/topic/a/b` |
| `/topic/**` | the remainder, including `/topic` itself |
| `/app/rooms/<room>` | one segment, captured as `room` |
| `/app/<room>/*` | captures and wildcards mixed |

Resolution is **exact first**: a literal destination always reaches its own handler whatever the declaration order,
so a catch-all cannot shadow it. Anything else is tested against the compiled patterns in declaration order, and the
first match wins.

### Boot-time validation

`getStompDefinitions` refuses, before the server listens:

| Mistake | Error |
|---|---|
| the same pattern twice on one controller | `@Destination("/a") is declared more than once on ChatStompController` |
| two controllers claiming one pattern | `@Destination("/a") is claimed by both ChatStompController and OtherController` |
| a malformed pattern | `@Destination("/a/<room") on ChatStompController: unclosed capture in destination pattern "/a/<room"` |

## Topics and queues

| Destination | Behaviour |
|---|---|
| anything under `topicPrefix` (`/topic`) | fan-out: every matching subscription receives the message, nothing is retained |
| anything under `queuePrefix` (`/queue`) | round-robin with retention: a message waits for a subscriber, moves to in-flight when written, and is removed only when acknowledged |

```
pending ──deliver──▶ in-flight ──ACK──▶ removed
   ▲                    │
   └─────NACK───────────┘   returns to the head, `redelivered: true`
   └──────disconnect────┘
```

Acknowledgement modes are honoured per subscription:

| `ack` header | Behaviour |
|---|---|
| `auto` (default) | the message is considered delivered when written |
| `client` | at-least-once; `ACK`/`NACK` from the client are applied |
| `client-individual` | same, per message |

A message in flight when the connection closes returns to the queue and is delivered to the next subscriber with
`redelivered: true`. Without a relay, a queue is **in-process only**: nothing survives a restart and a second instance
does not share it. Add a `relay` and the broker owns queues, persistence, redelivery and clustering.

### Examples

Fan-out to everyone listening on a topic:

```ts
@Destination("/app/broadcast")
broadcast(@FrameBody("utf8") text: string): void {
  this.hub.publish("/topic/news", text);          // every subscriber of /topic/news
}
```

A work queue shared between consumers, honouring acknowledgement:

```ts
@Destination("/app/jobs.submit")
submit(@FrameBody("utf8") work: string): void {
  this.hub.publish("/queue/jobs", work);          // retained until a consumer ACKs
}
```

Custom prefixes, when the application already uses `/events` and `/jobs`:

```ts
await pipeStomp(server, Application, {topicPrefix: "/events", queuePrefix: "/jobs"});
```

## `StompLink`

Injected into every handler of a `@StompController`. It is the connection, not the message bus — use `StompHub` or
`link.send` for routing.

| Member | Type | Description |
|---|---|---|
| `id` | `string` | connection id, also the `session` header |
| `version` | `StompVersion` | negotiated protocol version, `1.0` / `1.1` / `1.2` |
| `heartbeat` | `[number, number]` | `[send, receive]` offered to this client, milliseconds |
| `attributes` | `Record<string, any>` | session attributes, set from the `@OnConnect` return value |
| `identity` | `any` | reserved for `@typeix/resty-security`; see [Security](#security) |
| `open` | `boolean` | `false` once `ERROR` was sent or the link ended |
| `connected` | `boolean` | `true` after `CONNECT` was accepted |
| `subscriptions` | `Array<Subscription>` | active subscriptions of this connection |
| `send(destination, body, headers?)` | `string` | publish through the router; returns the `message-id` |
| `reply(frame, body, headers?)` | `string \| undefined` | answer on the frame's `reply-to` |
| `receipt(frame?)` | `void` | send a `RECEIPT` when the frame asked for one |
| `ack(messageId)` | `void` | send `ACK` |
| `nack(messageId)` | `void` | send `NACK` |
| `error(message, headers?)` | `void` | send `ERROR` and close |
| `end()` | `void` | stop writing without an `ERROR` |

The body of `send` and `reply` accepts a `string` (UTF-8), a `Buffer` (binary, gets `content-length` when it needs it)
or any object (JSON):

```ts
this.link.send("/topic/chat", "plain text");
this.link.send("/topic/chat", Buffer.from([0x01, 0x00, 0x02]));
this.link.send("/topic/chat", {from: "ada", text: "hello"});
```

Sending after `error()` or `end()` is silently ignored — a closed connection cannot be written to.

Sending the receipt yourself, when a handler does its own bookkeeping:

```ts
@Destination("/app/jobs.submit")
async submit(@Frame() frame: StompFrame, @FrameBody("utf8") work: string): Promise<void> {
  await this.jobs.enqueue(work);
  /** a no-op when the frame carried no `receipt` header */
  this.link.receipt(frame);
}
```

`@Frame()` is needed because `reply` and `receipt` describe *that* frame: which `reply-to` to answer and which
`receipt` id to satisfy.

## `StompHub`

The module-wide router. Inject it to publish from anywhere, including an http controller or a service:

```ts
@Injectable()
class JobService {
  constructor(private readonly hub: StompHub, private readonly store: JobStore) {}

  submit(work: string): string {
    /** returns the message id the subscriber will see */
    return this.hub.publish("/queue/jobs", {work});
  }

  async enqueue(work: string): Promise<void> {
    await this.store.append(work);
  }
}
```

| Member | Description |
|---|---|
| `publish(destination, body, headers?)` | route a message; returns the id |
| `subscribe(subscription)` | register a subscription (the dispatcher does this for `SUBSCRIBE`) |
| `unsubscribe(subscription)` | remove it and requeue its in-flight messages |
| `ack(subscriptionId, messageId)` | acknowledge a queue message |
| `nack(subscriptionId, messageId)` | reject it, returning it to the head |
| `closeSession(sessionId)` | drop every subscription of a connection |
| `stats(destination)` | `{pending, inFlight, subscribers}` for diagnostics |
| `isQueue(destination)` | whether a destination is routed as a queue |
| `subscribersOf(destination)` | subscriptions a topic message would reach |

Replace it when you need different routing — declare your own in `shared_providers` and `pipeStomp` reuses it instead
of creating a new one:

```ts
@RootModule({
  shared_providers: [{provide: StompHub, useFactory: () => new StompHub({maxQueueDepth: 100})}],
  controllers: [ChatStompController]
})
class Application {}
```

## Configuration

Configuration exists on four layers, and there is exactly one rule: **a value set closer to the controller wins**.

| Layer | Where | Scope | Precedence |
|---|---|---|---|
| decorator | `@StompConfiguration({…})` on the root module | the whole application | base |
| pipe argument | `pipeStomp(server, Class, config)` | every controller mounted by that call | overrides the decorator |
| controller | `@StompController({…})` | that one controller and its connections | overrides both |
| frame | the incoming frame | one handler call | – |

### `@StompConfiguration`

The declarative way, and the one to reach for: transport options belong next to `@RootModule`, not in a bootstrap
call, so the bootstrap stays `await pipeServer(...); await pipeStomp(...)`.

```ts
@StompConfiguration({
  path: "/ws",
  serverHeader: "acme-chat/1.4.0",
  heartbeat: [10000, 10000],
  maxFrameSize: 512 * 1024,
  maxQueueDepth: 5000,
  maxInFlight: 50,
  queueOverflow: "drop-oldest",
  topicPrefix: "/events",
  queuePrefix: "/jobs",
  socketOptions: {perMessageDeflate: false, maxPayload: 512 * 1024}
})
@RootModule({shared_providers: [], controllers: [ChatStompController]})
class Application {}

await pipeServer(server, Application);
await pipeStomp(server, Application);
```

The decorator must sit on the class passed to **both** `pipeServer` and `pipeStomp`. On a feature module it has no
effect, because only the root module is read.

Every value is checked **at class definition**, so a mistake fails at boot next to the line that caused it:

```text
@StompConfiguration: heartbeat must be a [send, receive] pair
@StompConfiguration: maxFrameSize must be a positive integer, received 0
@StompConfiguration: queueOverflow must be "reject" or "drop-oldest", received "explode"
@StompConfiguration: path must start with "/", received "ws"
@StompConfiguration: relay url "tcp://host" is not supported, use stomp://, stomps://, ws:// or wss://
```

### `pipeStomp`'s argument overrides it

An explicit object is still accepted and wins on every key it sets. That is what makes a second mount on another path,
or a test with tighter limits, possible without touching the class:

```ts
@StompConfiguration({path: "/ws", maxFrameSize: 512 * 1024, socketOptions: {perMessageDeflate: false}})
@RootModule({shared_providers: [], controllers: [ChatStompController]})
class Application {}

/** keeps the decorator's perMessageDeflate, changes the path and the limit */
await pipeStomp(server, Application, {path: "/second", maxFrameSize: 1024 * 1024});
```

`socketOptions` is the one key that **merges** instead of being replaced, so an argument that only sets `maxPayload`
keeps the declared `perMessageDeflate`. A `relay` is replaced whole — a url from one and credentials from the other is
never what anyone means.

| Option | Decorator | Pipe argument | Controller | Effective value |
|---|---|---|---|---|
| `path` | yes | yes | yes | controller, else pipe argument, else decorator, else `/stomp` |
| `maxFrameSize` | yes | yes | yes | same order, else 1 MiB |
| `heartbeat` | yes | yes | yes | same order, else `[0, 0]` |
| `socketOptions` | yes | yes | yes | **merged** in that order, later winning per key |
| `providers` | – | – | yes | that controller's connections only |
| `maxQueueDepth`, `maxInFlight`, `queueOverflow`, `topicPrefix`, `queuePrefix` | yes | yes | – | the router, which is application wide |
| `relay` | yes | yes | – | the router; takes precedence over a declared `StompHub` |
| `serverHeader`, `useSyncInjector` | yes | yes | – | the mount and the injectors |

### Server options

Everything `@StompConfiguration` accepts, and the same keys `pipeStomp` takes as its third argument. Every option is
optional; the table gives the default that applies when neither sets it.

| Option | Type | Default | Description |
|---|---|---|---|
| `path` | `string` | `"/stomp"` | WebSocket path every controller without its own `path` is mounted on |
| `serverHeader` | `string` | `"typeix-resty-stomp/9.2.0"` | `server` header of `CONNECTED`, for client compatibility checks |
| `heartbeat` | `[number, number]` | `[0, 0]` | `[send, receive]` this server offers, milliseconds; `0` disables a direction |
| `maxFrameSize` | `number` | `1048576` | largest frame accepted, bytes; enforced while reassembling **and** on a complete frame |
| `socketOptions` | `SocketOptions` | `{}` | forwarded to every `WebSocketServer`, merged with the controller's |
| `useSyncInjector` | `boolean` | `false` | use the synchronous injector for the connection and frame child injectors |
| `topicPrefix` | `string` | `"/topic"` | destination prefix routed as a topic (fan-out) |
| `queuePrefix` | `string` | `"/queue"` | destination prefix routed as a queue (round-robin with retention) |
| `maxQueueDepth` | `number` | `10000` | messages one queue may hold before `queueOverflow` applies |
| `maxInFlight` | `number` | `1000` | unacknowledged messages one subscription may hold |
| `queueOverflow` | `"reject" \| "drop-oldest"` | `"reject"` | a full queue refuses the publish with an error, or discards the oldest message |
| `relay` | `BrokerConfig` | – | forward to a broker instead of routing in process; see [Broker relay](#broker-relay) |

The queue options are read by the router **once**, when `pipeStomp` runs. With a `relay` they are irrelevant, because
the broker owns queues.

```ts
await pipeStomp(server, Application, {
  path: "/ws",
  serverHeader: "acme-chat/1.4.0",
  heartbeat: [10000, 10000],
  maxFrameSize: 512 * 1024,
  maxQueueDepth: 5000,
  maxInFlight: 50,
  queueOverflow: "drop-oldest",
  topicPrefix: "/events",
  queuePrefix: "/jobs",
  socketOptions: {perMessageDeflate: false, maxPayload: 512 * 1024}
});
```

### Controller options

Everything `@StompController` accepts. These override the server values for that controller only.

| Option | Type | Default | Description |
|---|---|---|---|
| `path` | `string` | server `path` | WebSocket path; **must be unique per server** |
| `providers` | `Array<IProvider \| Function>` | `[]` | per connection providers, resolved in the child injector next to `StompLink` |
| `socketOptions` | `SocketOptions` | `{}` | merged over the server's, per key |
| `maxFrameSize` | `number` | server value | largest frame accepted by this controller |
| `heartbeat` | `[number, number]` | server value | `[send, receive]` offered to this controller's clients |

```ts
@StompController({
  path: "/live",
  maxFrameSize: 256 * 1024,
  heartbeat: [0, 0],
  socketOptions: {maxPayload: 256 * 1024},
  providers: [PresenceService]
})
class LiveStompController {
  @Inject() presence: PresenceService;
  @Inject() link: StompLink;
}
```

Two controllers share one http server as long as their `path` differs. Two controllers claiming the same path is a
**boot error**, because the upgrade can only be routed to one of them:

```text
stomp path "/clash" is already used by another @StompController; give each controller its own path
```

### `SocketOptions`

The subset forwarded to `ws`:

| Option | Type | Default | Description |
|---|---|---|---|
| `backlog` | `number` | – | length of the pending connection queue; only used when `ws` owns the http server, so it has no effect here |
| `clientTracking` | `boolean` | `true` | track connections, which is what `connections` on the mount reports |
| `maxPayload` | `number` | `104857600` (100 MiB) | largest incoming WebSocket message, bytes; a `ws` default, not set by this package |
| `path` | `string` | – | ignored: routing comes from the controller `path`, because this package owns the upgrade |
| `perMessageDeflate` | `boolean \| object` | `false` | enable or configure permessage-deflate |
| `skipUTF8Validation` | `boolean` | `false` | skip UTF-8 validation, only for fully trusted clients |

`maxPayload` and `maxFrameSize` are different limits: `maxPayload` bounds **one WebSocket message**, `maxFrameSize`
bounds a **reassembled STOMP frame**. Keep `maxFrameSize` at or below `maxPayload`, or a valid frame can be rejected
by the transport before the frame layer sees it.

### Heart-beat

`heartbeat` is a `[send, receive]` pair in milliseconds, the same `cx,cy` STOMP uses. `0` disables that direction. The
value reported in `CONNECTED` is **negotiated** with the client, not echoed:

| Server offers | Client sends | Reported |
|---|---|---|
| `[10000, 20000]` | `heart-beat:5000,10000` | `10000,20000` |
| `[10000, 20000]` | `heart-beat:5000,30000` | `30000,20000` |
| `[0, 0]` | anything | `0,0` |
| `[10000, 10000]` | no header | `0,0` |

So the server's send interval is `max(server.send, client.receive)` and its expected receive interval is
`max(client.send, server.receive)`; a `0` on either side collapses that direction.

!!! warning "Timers are not implemented yet"

    The negotiated pair is reported and exposed as `link.heartbeat`, but this package does not emit `EOL` frames and
    does not close an idle connection. A client that requires heart-beats will see them missing. Use a proxy or the
    `ws` ping for idle detection until timers land.

### Precedence in practice

```ts
@StompConfiguration({maxFrameSize: 512 * 1024, path: "/ws"})
@RootModule({shared_providers: [], controllers: [SmallStompController, DefaultStompController, OtherStompController]})
class Application {}

await pipeStomp(server, Application, {maxFrameSize: 128 * 1024});   // beats the decorator

@StompController({maxFrameSize: 64 * 1024})            // 64 KiB, beats the pipe argument
class SmallStompController {}

@StompController({})                                   // 128 KiB, from the pipe argument
class DefaultStompController {}

@StompController({path: "/other", socketOptions: {perMessageDeflate: true}})
class OtherStompController {}                          // /other, deflate merged over the rest
```

### The router is created once per root module

`pipeStomp` resolves or creates the router and registers it on the module injector. A second `pipeStomp` call for the
same root module **reuses** it, so router options (`maxQueueDepth`, `maxInFlight`, `queueOverflow`, `topicPrefix`,
`queuePrefix`, `relay`) take effect only on the call that created it. Per-connection options (`path`, `maxFrameSize`,
`heartbeat`, `socketOptions`) apply on every call, because they belong to the mount.

### A declared `StompHub` ignores the server's queue options

If the application provides its own hub, `pipeStomp` reuses it and never constructs one, so `maxQueueDepth`,
`maxInFlight`, `queueOverflow`, `topicPrefix` and `queuePrefix` from the `pipeStomp` call are **not applied** — the hub
was built with its own options:

```ts
@RootModule({
  shared_providers: [{provide: StompHub, useFactory: () => new StompHub({maxQueueDepth: 100, queuePrefix: "/jobs"})}],
  controllers: [ChatStompController]
})
class Application {}

/** these queue options have no effect: the declared hub already exists */
await pipeStomp(server, Application, {maxQueueDepth: 5000});
```

### Programmatic mounting

`pipeStomp` is the normal entry point, but the pieces it uses are exported, which is what a custom transport or a test
harness needs:

```ts
import {getStompDefinitions, createStompHandler, StompHub, Logger} from "@typeix/resty-stomp";

const moduleInjector = (Application as any)["@typeix:moduleInjector"];
const router = new StompHub({maxQueueDepth: 100});

for (const definition of getStompDefinitions(moduleInjector)) {
  const socketInjector = moduleInjector.getInjector(definition.module.provider);
  await createStompHandler(server, socketInjector, definition, {path: "/stomp"}, router);
}
```

`getStompDefinitions` throws on a malformed or duplicated destination; `createStompHandler` mounts one controller and
returns `{server, connections}`.

### Using the relay client on its own

`StompClient` speaks STOMP to any broker, which is useful outside a relay — a worker that consumes from RabbitMQ, for
instance:

```ts
import {StompClient} from "@typeix/resty-stomp";

const client = new StompClient({
  url: "stomp://rabbitmq:61613",
  login: "svc",
  passcode: "secret",
  reconnectDelay: 1000
});

client.onFrame(frame => {
  if (frame.command === "MESSAGE") {
    handle(JSON.parse(frame.body.toString()));
  }
});

await client.connect();
client.send({
  command: "SUBSCRIBE",
  headers: {id: "worker", destination: "/queue/jobs", ack: "client-individual"},
  body: Buffer.alloc(0)
});
```

`parseBrokerUrl` is exported too, if you only need to validate a url: `parseBrokerUrl("stomp://host:61613")` returns
`{transport: "net", secure: false, host, port, path}`.


## Broker relay

Without a relay, `StompHub` keeps topics, queues and acknowledgements inside the process. Add a `relay` and the same
application forwards to an external STOMP broker instead: the broker owns the queues, so they survive a restart and are
shared by every instance of the application.

```ts
@StompConfiguration({
  relay: {
    url: "stomp://rabbitmq:61613",
    login: process.env.STOMP_LOGIN,
    passcode: process.env.STOMP_PASSCODE
  }
})
@RootModule({shared_providers: [], controllers: [ChatStompController]})
class Application {}

await pipeServer(server, Application);
await pipeStomp(server, Application);
```

The same object works as the third argument of `pipeStomp`, which wins over the decorator:

```ts
await pipeStomp(server, Application, {
  relay: {url: "stomp://localhost:61613", login: "svc", passcode: "secret"}
});
```

### Supported brokers

| Broker | Url | Notes |
|---|---|---|
| RabbitMQ with `rabbitmq_stomp` | `stomp://host:61613` | enable the plugin; use `virtualHost` for a vhost |
| ActiveMQ Artemis | `stomp://host:61613` | its STOMP acceptor |
| STOMP over TLS | `stomps://host:61614` | RabbitMQ's TLS STOMP listener by default; use whatever port your broker exposes |
| RabbitMQ `rabbitmq_web_stomp` | `ws://host:15674/ws` | STOMP over WebSocket |
| WebSocket over TLS | `wss://host/ws` | |

All five go through one client: the protocol layer is a byte codec, so only the transport differs. `parseBrokerUrl`
validates a url without connecting:

```ts
parseBrokerUrl("stomp://host:61613");
// {transport: "net", secure: false, host: "host", port: 61613, path: "/ws"}
```

### Relay options

| Option | Type | Default | Description |
|---|---|---|---|
| `url` | `string` | **required** | `stomp://`, `stomps://`, `ws://` or `wss://`; anything else throws at declaration |
| `login` | `string` | – | `CONNECT` login |
| `passcode` | `string` | – | `CONNECT` passcode |
| `virtualHost` | `string` | `/` | sent as the `host` header. RabbitMQ reads it as the vhost, so `/chat` connects to the `/chat` vhost; Artemis ignores it |
| `heartbeat` | `[number, number]` | – | `[cx, cy]` offered to the broker. Same negotiation rule as a client, applied in reverse |
| `reconnectDelay` | `number` | `1000` | base of the reconnect backoff, milliseconds; `0` disables reconnecting |
| `maxReconnectDelay` | `number` | `30000` | ceiling of that backoff |
| `connectHeaders` | `Record<string, string>` | – | extra `CONNECT` headers, e.g. `x-auth-token`. Keys are merged **over** the computed ones, so an entry here can override `host` or `heart-beat` |
| `forwardPrefixes` | `Array<string>` | – | only forward a `SEND` whose destination starts with one of these. Omitted, every `SEND` no local handler claims is forwarded |

Two of these deserve a longer note.

**`virtualHost`** is the RabbitMQ vhost, not a routing prefix. A broker with vhost `chat` needs
`virtualHost: "/chat"`, and the user must have permissions on it — otherwise the broker closes the session and the
error is `broker rejected the session: …`.

**`forwardPrefixes`** is a plain string prefix, not a path segment. `["/topic/"]` also matches `/topic/x` but not
`/topic` itself; use `["/topic", "/queue"]` when the bare destination should be forwarded too.

### What the relay does with a frame

| Client frame | Relay behaviour |
|---|---|
| `CONNECT` | answered locally; the relay has its own upstream session |
| `SUBSCRIBE` | forwarded as `session:client`, receipt answered by the broker |
| `UNSUBSCRIBE` | forwarded, receipt answered by the broker |
| `ACK` / `NACK` | forwarded with the client's `message-id`; redelivery is the broker's job |
| `SEND` with a local `@Destination` | handled by the controller, which publishes through the relay |
| `SEND` with no local handler | forwarded upstream, subject to `forwardPrefixes` |
| `DISCONNECT` | the upstream subscription is dropped |

Rewritten on the way out:

- `subscription` is namespaced to `session:client`, because the broker only knows the one upstream connection. A
  delivered `MESSAGE` is translated back, so the client always sees its own subscription id.
- `receipt` is replaced with a relay id and correlated back, so the client receives its own `receipt-id`.
- **`message-id` and `ack` are removed.** They are broker-assigned headers, and RabbitMQ rejects a `SEND` that carries
  `message-id` — `'message-id' is not allowed on 'SEND'`.

### Lifecycle and failure behaviour

| Event | Behaviour |
|---|---|
| `pipeStomp` while the broker is unreachable | **the call rejects** and the application does not start: `broker rejected the session: …`. A relay is not optional at boot |
| broker drops the session | reconnects with exponential backoff `min(reconnectDelay × 2ⁿ, maxReconnectDelay)` |
| after a reconnect | every subscription is re-established with the `ack` mode the client originally chose |
| `SEND` forwarded while the session is down | not forwarded; the client gets `ERROR: no handler for destination "…"` |
| a handler calls `link.send` while the session is down | the publish throws, which becomes `ERROR: broker is disconnected, cannot send SEND` and closes that client connection |
| the http server closes | the upstream session is closed with it |

There is **no buffering while the broker is down** and **no fallback to the in-process hub**. A publish that cannot
reach the broker fails loudly instead of silently dropping the message, which is the safer default for a work queue —
but it does mean a broker outage is visible to clients as an `ERROR` on the connection that tried to publish.

### What changes compared with the in-process hub

| | `StompHub` (default) | `BrokerRelay` |
|---|---|---|
| `/topic` fan-out | in process | broker exchange |
| `/queue` | in process, lost on restart | broker queue, durable and shared |
| several instances | each has its own state | one queue shared between them |
| `ack` / `nack` | tracked here | forwarded; redelivery is the broker's |
| `SUBSCRIBE` receipt | answered immediately | answered when the broker confirmed the binding |
| `SEND` receipt | answered immediately | answered when the broker confirmed |
| `maxQueueDepth`, `maxInFlight`, `queueOverflow` | enforced | **ignored** — the broker owns queue limits |
| `topicPrefix`, `queuePrefix` | routes the destination | **ignored** — the broker decides, from its own config |
| survives a restart | no | yes, as far as the broker persists |

A relay also takes precedence over a `StompHub` declared in `shared_providers`: two routers cannot own the same
subscription.

### A controller publishing through the broker

`/app/...` stays the application prefix; `/topic` and `/queue` belong to the broker. A handler publishes with
`link.send` or `hub.publish` exactly as before — the router is the only thing that changed:

```ts
@Destination("/app/chat.send")
send(@FrameBody("utf8") text: string): void {
  /** reaches subscribers on every instance, through the broker */
  this.link.send("/topic/chat", {from: this.link.attributes.user, text});
}

@Destination("/app/jobs.submit")
submit(@FrameBody("utf8") work: string): void {
  /** a broker queue: retained, redelivered, shared between instances */
  this.hub.publish("/queue/jobs", work);
}
```

`StompHub` is still the injectable type when a relay is active — it is the `MessageRouter` interface's default
implementation, and `pipeStomp` puts the relay under the same token, so a controller does not change.

### Running one broker with several instances

```ts
// the same code in instance A and instance B
await pipeServer(server, Application);
await pipeStomp(server, Application);
```

A client subscribed on **B** receives a message a handler on **A** published. That is the property the in-process hub
cannot offer, and it is what the real-broker suite asserts.

### Running the broker tests

The relay is tested against a fake in-process broker on every `npm test`, so CI needs no container. A second suite runs
against a real broker when you point it at one:

```bash
docker run -d --name stomp-broker -p 61613:61613 \
  -e RABBITMQ_DEFAULT_USER=svc -e RABBITMQ_DEFAULT_PASS=secret \
  rabbitmq:3.13 \
  sh -c "rabbitmq-plugins enable --offline rabbitmq_stomp && rabbitmq-server"

STOMP_BROKER_URL=stomp://127.0.0.1:61613 \
STOMP_BROKER_LOGIN=svc STOMP_BROKER_PASSCODE=secret npm test
```

That suite publishes on one application instance and asserts the message arrives at a subscriber on a **different**
instance, for both a queue and a topic. It retries the mount for a few seconds, because a container maps its port
before `rabbitmq_stomp` is ready to accept a session.


## Security

`@Guard`, `@GuardResult` and `@CurrentIdentity` from `@typeix/resty-security` are **not** wired into STOMP yet: its
method interceptor reads the request from the http pipeline, so a rule cannot see a STOMP frame. `link.identity` stays
`undefined` for the same reason.

The equivalents today:

| Need | Do this |
|---|---|
| authenticate the connection | return the identity from `@OnConnect()`, or throw to refuse it |
| authorise a destination | return `false` from `@OnSubscribe(pattern)` |
| reject one message | throw from the handler; the client gets `ERROR` and the connection closes |
| read the identity in a handler | `this.link.attributes.user`, set by `@OnConnect()` |

```ts
@OnConnect()
connect(@FrameHeaders() headers: Record<string, string>): object {
  const user = this.users.byToken(headers.token);
  if (user === null) {
    throw new Error("Unauthorized");       // answered as ERROR, connection closed
  }
  return {user: user.name, roles: user.roles};
}

@OnSubscribe("/topic/private/**")
guard(): boolean {
  return (this.link.attributes.roles ?? []).includes("admin");
}
```

## Telemetry

When a telemetry provider is published under the `TELEMETRY` token, STOMP traffic produces nested spans:

| Span | Kind | Attributes |
|---|---|---|
| `stomp connection` | `server` | `network.protocol.name: "stomp"`, `typeix.stomp.controller` |
| `stomp <COMMAND>` / `stomp <COMMAND> <destination>` | `internal`, child of the connection span | `network.protocol.name`, `messaging.system: "stomp"`, `stomp.command`, `messaging.destination.name` when present, `typeix.stomp.handler`, `typeix.stomp.controller` |

The connection span ends when the connection closes. Every handler and lifecycle frame runs inside `runInTelemetrySpan`
from `@typeix/resty`, so handler errors are recorded on the frame span and rethrown unchanged. No provider means no
spans.

## Protocol behaviour

| Situation | Result |
|---|---|
| `CONNECT` / `STOMP` | `CONNECTED` with the negotiated version, `server` and `heart-beat` |
| missing `accept-version` | treated as a 1.0 client |
| unsupported `accept-version` | `ERROR` listing `1.0,1.1,1.2`, connection closed |
| any frame before `CONNECT` | `ERROR`, connection closed |
| `receipt` header on any frame | `RECEIPT` with `receipt-id` |
| `SEND` to an unknown destination | `ERROR`, unless a relay forwards it |
| a handler that throws | `ERROR` with the thrown message, connection closed |
| `ACK` / `NACK` | applied to the queue |
| `BEGIN` / `COMMIT` / `ABORT` | `ERROR: transactions are not supported` |
| malformed frame | `ERROR`, connection closed |
| frame over `maxFrameSize` | `ERROR`, connection closed |

Frames of one connection are processed **in order**, one at a time: STOMP is a single ordered stream, and serializing
removes any chance of two handlers interleaving side effects.

### Error messages

| Message | Cause |
|---|---|
| `@StompConfiguration: <option> …` | an invalid value in `@StompConfiguration`, at class definition |
| `Rest application server must be initialized, please use await pipeServer(server, Application) first` | `pipeStomp` called before `pipeServer` |
| `@Destination("…") is declared more than once on …` | duplicate pattern on one controller |
| `@Destination("…") is claimed by both … and …` | two controllers, one pattern |
| `unclosed capture in destination pattern "…"` | `<name` without `>` |
| `empty capture name in destination pattern "…"` | `<>` |
| `destination pattern must be a non-empty string` | `@Destination("")` |
| `received SEND before CONNECT` | a frame before the session was established |
| `SEND without a destination header` | `SEND` with no `destination` |
| `no handler for destination "…"` | no `@Destination` matches, and no relay |
| `SUBSCRIBE requires id and destination headers` | incomplete `SUBSCRIBE` |
| `UNSUBSCRIBE requires an id header` | incomplete `UNSUBSCRIBE` |
| `subscription to "…" was refused` | an `@OnSubscribe` handler returned `false` |
| `transactions are not supported` | `BEGIN` / `COMMIT` / `ABORT` |
| `frame exceeds <n> bytes` | `maxFrameSize` exceeded |
| `unknown ack mode "…", expected auto, client or client-individual` | an `ack` header the server cannot honour |
| `stomp path "…" is already used by another @StompController` | two controllers with one `path` on one server |
| `unknown frame command "…"` | not a STOMP command |
| `invalid content-length "…"` | not a number |
| `frame body is shorter than content-length` | truncated body |
| `broker is disconnected, cannot send SEND` | relay used while the broker session is down |
| `broker rejected the session: …` | `CONNECT` refused by the broker |
| `queue /queue/x is full (<n> messages)` | `queueOverflow: "reject"` and a full queue |

## Exports

| Export | Kind | Purpose |
|---|---|---|
| `pipeStomp(server, Class, config?)` | function | mount every `@StompController` |
| `@StompConfiguration`, `STOMP_CONFIGURATION`, `stompConfigurationOf`, `mergeStompConfiguration` | decorator / function | transport configuration on the root module |
| `StompServerConfig` | type | the options above |
| `@StompController`, `IStompControllerOptions`, `SocketOptions` | decorator / types | controller and its options |
| `@Destination`, `@OnConnect`, `@OnDisconnect`, `@OnStompError`, `@OnSubscribe`, `@OnUnsubscribe` | decorator | handler binding |
| `@FrameBody`, `@FrameHeaders`, `@FrameHeader`, `@FrameParam`, `@Frame` | decorator | frame parameters |
| `StompLink`, `LinkOptions`, `Subscription`, `AckMode` | class / types | the connection a controller injects |
| `StompHub`, `StompHubOptions`, `QueuedMessage` | class / types | the in-process router |
| `MessageRouter`, `PendingReceipt` | type | the router contract a relay implements |
| `BrokerRelay`, `BrokerConfig`, `StompClient`, `BrokerState`, `BrokerEndpoint`, `parseBrokerUrl` | class / types | the broker relay |
| `getStompDefinitions`, `createStompHandler`, `MountedStompController`, `STOMP_ERROR` | function / types | discovery and mounting |
| `StompFrame`, `StompProtocolError`, `parseFrame`, `writeFrame`, `FrameBuffer`, `StompCommand`, `negotiateVersion`, `negotiateHeartbeat` | protocol | frame codec, for tests and custom transports |
| `compileDestination`, `matchDestination`, `DestinationRegistry` | function / class | destination matching |

## Testing your own application

An integration test needs a real socket, because the protocol is the transport:

```ts
import {createServer} from "http";
import {AddressInfo} from "net";
import {pipeServer} from "@typeix/resty";
import {pipeStomp} from "@typeix/resty-stomp";

let server: ReturnType<typeof createServer>;
let port: number;

beforeAll(async () => {
  server = createServer();
  await pipeServer(server, Application);
  await pipeStomp(server, Application);
  await new Promise<void>(resolve => server.listen(0, () => resolve()));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
});
```

`listen(0)` lets the OS pick a port, so parallel suites never collide. For the client, either `@stomp/stompjs`
(easiest) or `FrameBuffer` plus `writeFrame` when you want to send a malformed frame on purpose:

```ts
import {FrameBuffer, writeFrame} from "@typeix/resty-stomp";

socket.send(writeFrame({command: "SEND", headers: {destination: "/app/chat.send"}, body: Buffer.from("hi")}));

const buffer = new FrameBuffer();
socket.on("message", data => {
  for (const chunk of buffer.push(data)) {
    if (chunk.kind === "frame" && chunk.frame.command === "MESSAGE") {
      console.log(chunk.frame.body.toString());
    }
  }
});
```

## Limitations

- **No heart-beat timers.** The interval is negotiated correctly and reported in `CONNECTED` (and as
  `link.heartbeat`), but this package does not emit `EOL` frames and does not close an idle connection. Use a proxy or
  `ws` ping for idle detection until timers land.
- **A queue is in-process unless you add a relay.** Without one, nothing survives a restart and a second instance does
  not share it.
- **`@Guard` is not wired**; see [Security](#security).
- **Transactions** (`BEGIN`, `COMMIT`, `ABORT`) answer `ERROR`.
- **STOMP over raw TCP** is not served; clients connect with WebSocket. The relay's *outbound* side does speak TCP.
- **SockJS** fallback is not implemented.

## Supported and not

| Area | Status |
|---|---|
| STOMP 1.0, 1.1, 1.2 over WebSocket | yes |
| `/topic` fan-out, `/queue` round-robin | yes |
| `ack: auto`, `client`, `client-individual` with redelivery | yes |
| receipts | yes |
| broker relay: RabbitMQ, Artemis, `stomp://`, `ws://` | yes |
| heart-beat negotiation | yes; timers not implemented |
| transactions | refused with `ERROR` |
| persisted or shared queues without a broker | no |
| STOMP over raw TCP (inbound) | no |
| SockJS | no |

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty-stomp
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
