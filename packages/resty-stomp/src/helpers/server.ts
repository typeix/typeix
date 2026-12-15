import {
  Injector,
  IProvider,
  isObject,
  Logger,
  ModuleInjector,
  SyncInjector,
  SyncModuleInjector,
  verifyProvider,
  verifyProviders,
  getTelemetry,
  runInTelemetrySpan,
  TelemetryContext,
  TelemetrySpan
} from "@typeix/resty";
import {IMetadata} from "@typeix/metadata";
import {IncomingMessage} from "http";
import {
  Destination,
  FRAME,
  FRAME_BODY,
  FRAME_HEADER,
  FRAME_HEADERS,
  FRAME_PARAM,
  OnConnect,
  OnDisconnect,
  OnStompError,
  OnSubscribe,
  OnUnsubscribe,
  StompController
} from "../decorators";
import {IModuleMetadata, StompDefinition} from "../interfaces";
import {FrameBuffer, FrameChunk, StompFrame, StompProtocolError, negotiateHeartbeat, negotiateVersion, writeFrame} from "../protocol";
import {StompHub} from "../session/hub";
import {StompLink} from "../session/link";
import {MessageRouter} from "../broker/types";
import {DestinationRegistry, compileDestination, matchDestination} from "../session/registry";
import {StompServerConfig} from "../servers/server";

/**
 * Token carrying the protocol error a lifecycle hook is observing.
 */
export const STOMP_ERROR = "@typeix:stomp:error";

/**
 * Injector anchor for the per-frame scope.
 *
 * Only a carrier: the frame values are providers, the instance itself is never used. That is the
 * same shape resty uses per request, without inventing a token for every possible header.
 */
class FrameScope {
}

/**
 * Compiled destinations of one controller, built once.
 */
const registries: WeakMap<StompDefinition, DestinationRegistry> = new WeakMap();

/**
 * Controllers mounted per http server, so one upgrade listener can route them all.
 */
const mounts: WeakMap<any, Array<{path: string; server: any}>> = new WeakMap();

/**
 * @since 9.2.0
 * @function
 * @name getStompDefinitions
 *
 * @description
 * Collect every `@StompController` from the module graph.
 *
 * Same walk as the websocket packages: iterate module metadata, keep the controllers carrying this
 * decorator. Everything that can fail is checked here, at boot — a malformed destination pattern, a
 * destination declared twice on one controller, or two controllers claiming the same destination.
 *
 * @param moduleInjector the module injector `pipeServer` produced
 * @throws Error on an invalid or duplicate destination
 */
export function getStompDefinitions(moduleInjector: SyncModuleInjector | ModuleInjector): Array<StompDefinition> {
  const definitions: Array<StompDefinition> = [];
  moduleInjector.getAllMetadata().forEach((moduleMetadata: IModuleMetadata, module: Function) => {
    verifyProviders(moduleMetadata.controllers ?? [])
      .filter((provider: IProvider) => Injector.Sync.getAllMetadataForTarget(provider).some(item => item.decorator === StompController))
      .forEach((provider: IProvider) => {
        const allControllerMetadata = Injector.Sync.getAllMetadataForTarget(provider);
        const controllerMetadata = allControllerMetadata.find(item => item.decorator === StompController)?.args;
        const destinations = allControllerMetadata.filter(item => item.decorator === Destination);
        const seen = new Set<string>();
        for (const destination of destinations) {
          const pattern = destination.args?.destination;
          let compiled;
          try {
            compiled = compileDestination(pattern);
          } catch (error) {
            throw new Error(`@Destination("${pattern}") on ${provider.provide.name}: ${(error as Error).message}`);
          }
          if (seen.has(compiled.pattern)) {
            throw new Error(`@Destination("${pattern}") is declared more than once on ${provider.provide.name}`);
          }
          seen.add(compiled.pattern);
        }
        definitions.push({
          module: {provider: verifyProvider(module), metadata: moduleMetadata},
          controller: {provider, metadata: controllerMetadata},
          allControllerMetadata,
          destinations,
          subscriptions: allControllerMetadata.filter(item => item.decorator === OnSubscribe),
          unsubscriptions: allControllerMetadata.filter(item => item.decorator === OnUnsubscribe),
          connect: allControllerMetadata.find(item => item.decorator === OnConnect),
          disconnect: allControllerMetadata.find(item => item.decorator === OnDisconnect),
          error: allControllerMetadata.find(item => item.decorator === OnStompError)
        });
      });
  });
  const owners = new Map<string, string>();
  for (const definition of definitions) {
    for (const destination of definition.destinations) {
      const pattern = destination.args.destination;
      const name = definition.controller.provider.provide.name;
      const owner = owners.get(pattern);
      if (owner !== undefined && owner !== name) {
        throw new Error(`@Destination("${pattern}") is claimed by both ${owner} and ${name}`);
      }
      owners.set(pattern, name);
    }
  }
  return definitions;
}

/**
 * Compiled destinations of one controller.
 * @param definition controller definition
 */
function registryFor(definition: StompDefinition): DestinationRegistry {
  const cached = registries.get(definition);
  if (cached !== undefined) {
    return cached;
  }
  const registry = new DestinationRegistry();
  for (const handler of definition.destinations) {
    registry.add(handler.args.destination, handler);
  }
  registries.set(definition, registry);
  return registry;
}

/**
 * Providers a frame contributes to the injector.
 *
 * Every header gets its own token, because `@FrameHeader("receipt")` is
 * `Inject(FRAME_HEADER + "receipt")` — the same composition `@PathParam` uses. Captured destination
 * parameters work the same way.
 *
 * @param frame the frame being handled
 * @param params destination captures
 */
function frameProviders(frame: StompFrame, params: Record<string, string>): Array<IProvider> {
  const providers: Array<IProvider> = [
    {provide: FRAME, useValue: frame},
    {provide: FRAME_HEADERS, useValue: frame.headers},
    {provide: FRAME_BODY + "", useValue: frame.body},
    {provide: FRAME_BODY + "utf8", useValue: frame.body.toString("utf8")}
  ];
  for (const [name, value] of Object.entries(frame.headers)) {
    providers.push({provide: FRAME_HEADER + name, useValue: value});
  }
  for (const [name, value] of Object.entries(params)) {
    providers.push({provide: FRAME_PARAM + name, useValue: value});
  }
  return providers;
}

/**
 * Describe the receipt a frame asked for, so the router can answer it.
 *
 * @param frame the frame
 * @param socket connection it came from
 */
function receiptHook(frame: StompFrame, socket: any): {id: string; reply: (reply: StompFrame) => void} | undefined {
  const id = frame.headers.receipt;
  if (id === undefined) {
    return undefined;
  }
  return {id, reply: reply => socket.send(writeFrame(reply))};
}

/**
 * Whether a token describes an optional part of a frame.
 *
 * A header or a destination capture the client did not send has no provider, and a handler written as
 * `@FrameHeader("receipt") receipt?: string` must receive `undefined` rather than fail the dispatch.
 * Everything else keeps strict resolution, so a missing service is still an error.
 *
 * @param token parameter token
 */
function isOptionalToken(token: any): boolean {
  return typeof token === "string" && (token.startsWith(FRAME_HEADER) || token.startsWith(FRAME_PARAM));
}

/**
 * Resolve one handler parameter.
 *
 * Frame tokens are optional and decode on demand; anything else is a normal injector lookup, which is
 * what injects a service into a handler.
 *
 * @param injector frame injector
 * @param token parameter token
 */
function resolveParameter(injector: SyncInjector | Injector, token: any): any {
  if (typeof token === "string" && token.startsWith(FRAME_BODY)) {
    if (injector.has(token)) {
      return injector.get(token);
    }
    /** an encoding beyond the pre-provided ones is decoded from the raw body */
    const encoding = token.slice(FRAME_BODY.length);
    return injector.get(FRAME_BODY + "").toString(encoding === "" ? undefined : encoding);
  }
  if (isOptionalToken(token) && !injector.has(token)) {
    return undefined;
  }
  return injector.get(token);
}

/**
 * Call a handler, resolving its parameters from the frame injector.
 *
 * The direct counterpart of resty's `getMethodParams`: a decorated parameter names a token provided on
 * the frame injector, so resolution is a `get`; an undecorated parameter resolves by its declared type,
 * which is how a service is injected into a handler.
 *
 * @param injector frame injector
 * @param definition controller definition
 * @param handler handler metadata
 * @param controller the controller instance
 */
async function invokeHandler(
  injector: SyncInjector | Injector,
  definition: StompDefinition,
  handler: IMetadata,
  controller: any
): Promise<any> {
  const declared: Array<any> = definition.allControllerMetadata.find(item =>
    item.propertyKey === handler.propertyKey && item.metadataKey === "design:paramtypes"
  )?.args?.slice() ?? [];
  const decorated = definition.allControllerMetadata.filter(item =>
    item.propertyKey === handler.propertyKey && item.type === "parameter"
  );
  const count = Math.max(declared.length, decorated.length);
  const args: Array<any> = [];
  for (let index = 0; index < count; index++) {
    const parameter = decorated.find(item => item.paramIndex === index);
    /**
     * `@Inject()` with no token means "by declared type", which is what `@Inject() logger: Logger`
     * relies on. Only a token actually given by a decorator overrides the type.
     */
    const token = parameter?.args?.token ?? declared[index];
    args.push(resolveParameter(injector, token));
  }
  return Reflect.get(controller, handler.propertyKey as string | symbol).apply(controller, args);
}

/**
 * Route an upgrade to the controller whose path matches.
 *
 * `ws` aborts an upgrade with a 400 when a `WebSocketServer` created with `server` and a `path` does
 * not own it, so one server per controller cannot coexist. Routing here instead lets every controller
 * share the http server.
 *
 * An upgrade no controller claims is destroyed rather than left hanging.
 *
 * @param httpServer the server
 * @param request upgrade request
 * @param socket underlying socket
 * @param head first bytes already read
 */
function dispatchUpgrade(httpServer: any, request: any, socket: any, head: Buffer): void {
  const url = new URL(request.url ?? "/", "http://localhost");
  const candidates = (mounts.get(httpServer) ?? []).filter(item => item.path === url.pathname);
  if (candidates.length === 0) {
    socket.destroy();
    return;
  }
  const target = candidates[candidates.length - 1];
  target.server.handleUpgrade(request, socket, head, (upgraded: any) => {
    target.server.emit("connection", upgraded, request);
  });
}

/**
 * Register a controller path and install the dispatcher once per server.
 *
 * @param httpServer the server
 * @param path websocket path this controller owns
 * @param server the controller's `WebSocketServer`
 */
function mountUpgrade(httpServer: any, path: string, server: any): void {
  const existing = mounts.get(httpServer);
  if (existing === undefined) {
    mounts.set(httpServer, [{path, server}]);
    httpServer.on("upgrade", (request: any, socket: any, head: Buffer) => dispatchUpgrade(httpServer, request, socket, head));
    return;
  }
  /**
   * One path, one controller. Without this the second mount silently shadows the first, because the
   * dispatcher can only route an upgrade to a single `WebSocketServer`.
   */
  if (existing.some(item => item.path === path)) {
    throw new Error(`stomp path "${path}" is already used by another @StompController; give each controller its own path`);
  }
  existing.push({path, server});
}

/**
 * @since 9.2.0
 * @interface
 * @name MountedStompController
 *
 * @description
 * What `createStompHandler` returns, so `pipeStomp` can inspect or close what it mounted.
 */
export interface MountedStompController {
  /** the underlying websocket server */
  server: any;
  /** connections currently open */
  readonly connections: number;
}

/**
 * @since 9.2.0
 * @function
 * @name createStompHandler
 *
 * @description
 * Mount one controller on its WebSocket path.
 *
 * Per connection the controller is built in a child injector, so `@Inject()`, `IAfterConstruct` and
 * `Logger` behave as they do for an http controller, and the injector is destroyed on close. Per frame
 * a further child injector carries the frame-scoped tokens, which is what stops one handler's headers
 * reaching a concurrent one — the same isolation resty gives per http request.
 *
 * Frames of one connection are processed **in order**, one at a time: STOMP is a single ordered
 * stream, and serializing removes any chance of two handlers interleaving their side effects.
 *
 * @param httpServer the server `pipeServer` was given, so the upgrade is served on the same port
 * @param socketInjector injector of the module declaring the controller
 * @param definition controller definition
 * @param config server configuration
 * @param hub shared routing state
 */
export async function createStompHandler(
  httpServer: any,
  socketInjector: SyncInjector | Injector,
  definition: StompDefinition,
  config: StompServerConfig,
  router: MessageRouter
): Promise<MountedStompController> {
  const {WebSocketServer} = await import("ws");
  const options = definition.controller.metadata ?? {};
  const path = options.path ?? config.path ?? "/stomp";
  const server = new WebSocketServer({
    /**
     * Server defaults first, controller values on top: a controller has to be able to tighten a
     * limit the server set, and spreading the other way round silently ignored it.
     * `noServer` last because the upgrade is routed by this package, not by `ws`.
     */
    ...(config.socketOptions ?? {}),
    ...(options.socketOptions ?? {}),
    noServer: true
  });
  mountUpgrade(httpServer, path, server);
  const mounted = {
    server,
    /** open connections right now, from the `ws` client set */
    get connections(): number {
      return server.clients.size;
    }
  };
  let counter = 0;

  /**
   * Read the module logger, for failures that happen before a connection injector exists.
   */
  const loggerOf = (): Logger => {
    try {
      return socketInjector.get(Logger);
    } catch {
      return {error: () => undefined, debug: () => undefined, info: () => undefined} as any;
    }
  };

  /**
   * Build the connection: injector, controller, stream reader and event wiring.
   * @param socket the websocket
   * @param request the upgrade request
   */
  const setUpConnection = async (socket: any, request: IncomingMessage): Promise<void> => {
    const sessionId = `session-${++counter}`;
    const link = new StompLink({
      id: sessionId,
      version: "1.2",
      writer: wire => socket.send(wire),
      heartbeat: options.heartbeat ?? config.heartbeat,
      router
    });
    const providers: Array<IProvider> = [
      {provide: IncomingMessage, useValue: request},
      {provide: StompLink, useValue: link},
      {provide: StompHub, useValue: router},
      ...verifyProviders(options.providers ?? [])
    ];
    const injector = config.useSyncInjector ?
      Injector.Sync.createAndResolveChild(<SyncInjector>socketInjector, definition.controller.provider, providers) :
      await Injector.createAndResolveChild(<Injector>socketInjector, definition.controller.provider, providers);
    const controller = injector.get(definition.controller.provider.provide);
    const logger = injector.get(Logger);
    const telemetry = getTelemetry(injector) ?? getTelemetry(socketInjector);
    const controllerName = definition.controller.provider?.provide?.name;
    let connectionSpan: TelemetrySpan | undefined;
    let connectionContext: TelemetryContext | undefined;
    if (telemetry !== undefined) {
      try {
        connectionSpan = telemetry.startSpan("stomp connection", {
          kind: "server",
          attributes: {
            "network.protocol.name": "stomp",
            "typeix.stomp.controller": controllerName
          }
        });
        connectionContext = connectionSpan?.context?.() ?? {value: connectionSpan};
      } catch {
        connectionSpan = undefined;
        connectionContext = undefined;
      }
    }
    const buffer = new FrameBuffer({maxFrameSize: options.maxFrameSize ?? config.maxFrameSize});
    let connected = false;
    let closed = false;

    const close = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      router.closeSession(sessionId);
      socket.removeAllListeners();
      injector.destroy();
      try {
        connectionSpan?.setStatus({code: "ok"});
        connectionSpan?.end();
      } catch {
        /** telemetry must never change the connection lifecycle */
      }
    };

    /**
     * Run a handler in a frame-scoped child injector, then destroy it.
     * @param handler handler metadata
     * @param frame the frame being handled
     * @param params destination captures
     * @param extra providers beyond the frame ones
     */
    const run = async (
      handler: IMetadata,
      frame: StompFrame,
      params: Record<string, string> = {},
      extra: Array<IProvider> = []
    ): Promise<any> => {
      const destination = frame.headers?.destination;
      return await runInTelemetrySpan(
        telemetry,
        `stomp ${frame.command}${destination === undefined ? "" : " " + destination}`,
        {
          kind: "internal",
          ...(connectionContext === undefined ? {} : {parent: connectionContext}),
          attributes: {
            "network.protocol.name": "stomp",
            "messaging.system": "stomp",
            "stomp.command": frame.command,
            ...(destination === undefined ? {} : {"messaging.destination.name": destination}),
            "typeix.stomp.handler": String(handler.propertyKey),
            "typeix.stomp.controller": controllerName
          }
        },
        async () => {
          const scoped = frameProviders(frame, params).concat(extra);
          const child = config.useSyncInjector ?
            Injector.Sync.createAndResolveChild(<SyncInjector>injector, FrameScope, scoped) :
            await Injector.createAndResolveChild(<Injector>injector, FrameScope, scoped);
          try {
            return await invokeHandler(child, definition, handler, controller);
          } finally {
            child.destroy();
          }
        }
      );
    };

    /**
     * Run a lifecycle hook, when the controller declares one.
     * @param handler hook metadata
     * @param frame frame that triggered it, if any
     * @param extra providers
     */
    const lifecycle = async (
      handler: IMetadata | undefined,
      frame?: StompFrame,
      extra: Array<IProvider> = []
    ): Promise<any> => handler === undefined ?
      undefined :
      run(handler, frame ?? {command: "DISCONNECT", headers: {}, body: Buffer.alloc(0)}, {}, extra);

    /**
     * Answer a protocol error: log, notify, write `ERROR`, close.
     *
     * `Error` is provided as well as the token: a hook written as `failed(err: Error)` has no parameter
     * decorator, and an undecorated parameter resolves by its declared type.
     *
     * @param error the error
     */
    const fail = async (error: Error): Promise<void> => {
      logger.error({message: "stomp protocol error", error: error.message});
      link.error(error.message);
      await lifecycle(definition.error, undefined, [
        {provide: Error, useValue: error},
        {provide: STOMP_ERROR, useValue: error}
      ]);
      close();
    };

    /**
     * Run every `@OnSubscribe` / `@OnUnsubscribe` handler whose pattern matches.
     *
     * A handler returning `false` refuses the operation, which is how a subscription is denied without
     * dropping the connection.
     *
     * @param handlers handlers to consider
     * @param frame the frame
     */
    const filters = async (handlers: Array<IMetadata>, frame: StompFrame): Promise<boolean> => {
      for (const handler of handlers) {
        const pattern = handler.args?.destination;
        if (pattern !== undefined && matchDestination(compileDestination(pattern), frame.headers.destination ?? "") === null) {
          continue;
        }
        if (await run(handler, frame) === false) {
          return false;
        }
      }
      return true;
    };

    const onSend = async (frame: StompFrame): Promise<void> => {
      const destination = frame.headers.destination;
      if (destination === undefined) {
        throw new StompProtocolError("SEND without a destination header", frame.command);
      }
      const resolved = registryFor(definition).resolve(destination);
      if (resolved === null) {
        /**
         * No controller handles this destination. With a broker relay it is forwarded upstream — the
         * broker then owns delivery, and the receipt comes back from it rather than from here. Without
         * one it stays an error, because a SEND nobody handles has nowhere to go.
         */
        if (router.forwardSend?.(frame, sessionId, reply => socket.send(writeFrame(reply))) === true) {
          return;
        }
        throw new StompProtocolError(`no handler for destination "${destination}"`, frame.command);
      }
      await run(resolved.handler, frame, resolved.params);
      link.receipt(frame);
    };

    const onSubscribe = async (frame: StompFrame): Promise<void> => {
      const id = frame.headers.id;
      const destination = frame.headers.destination;
      if (id === undefined || destination === undefined) {
        throw new StompProtocolError("SUBSCRIBE requires id and destination headers", frame.command);
      }
      if (!await filters(definition.subscriptions, frame)) {
        throw new StompProtocolError(`subscription to "${destination}" was refused`, frame.command);
      }
      const ack = frame.headers.ack ?? "auto";
      if (ack !== "auto" && ack !== "client" && ack !== "client-individual") {
        /**
         * An unknown mode cannot be honoured: treating it as `auto` would drop the guarantee the
         * client asked for, and treating it as `client` would leave messages in flight forever.
         */
        throw new StompProtocolError(`unknown ack mode "${ack}", expected auto, client or client-individual`, frame.command);
      }
      const subscription = link.writerFor({id, sessionId, destination, ack});
      link.track(subscription);
      /**
       * A broker answers the receipt itself, once the subscription is really bound; then answering it
       * here would be a lie the application can observe.
       */
      const answersReceipt = router.subscribe(subscription, receiptHook(frame, socket));
      if (!answersReceipt) {
        link.receipt(frame);
      }
    };

    const onUnsubscribe = async (frame: StompFrame): Promise<void> => {
      const id = frame.headers.id;
      if (id === undefined) {
        throw new StompProtocolError("UNSUBSCRIBE requires an id header", frame.command);
      }
      const subscription = link.untrack(id);
      const answersReceipt = subscription === undefined ?
        false :
        router.unsubscribe(subscription, receiptHook(frame, socket));
      await filters(definition.unsubscriptions, frame);
      if (!answersReceipt) {
        link.receipt(frame);
      }
    };

    /**
     * Accept a `CONNECT` frame and answer `CONNECTED`.
     * @param frame the frame
     */
    const onConnect = async (frame: StompFrame): Promise<void> => {
      const version = negotiateVersion(frame.headers["accept-version"]);
      if (version === null) {
        throw new StompProtocolError("supported protocol versions are 1.0,1.1,1.2", frame.command);
      }
      link.setVersion(version);
      /**
       * Reported as negotiated, not as offered: telling a client an interval this server will not
       * honour is worse than reporting `0,0`.
       */
      const negotiated = negotiateHeartbeat(link.heartbeat, frame.headers["heart-beat"]);
      const attributes = await lifecycle(definition.connect, frame);
      if (isObject(attributes) && attributes !== null) {
        link.attributes = {...link.attributes, ...(attributes as object)};
      }
      connected = true;
      link.connected = true;
      socket.send(writeFrame({
        command: "CONNECTED",
        headers: {
          version,
          server: config.serverHeader ?? "typeix-resty-stomp/9.2.0",
          "heart-beat": `${negotiated[0]},${negotiated[1]}`
        },
        body: Buffer.alloc(0)
      }));
    };

    /**
     * Dispatch one frame that arrived after `CONNECT`.
     * @param frame the frame
     */
    const dispatch = async (frame: StompFrame): Promise<void> => {
      switch (frame.command) {
        case "SEND":
          await onSend(frame);
          return;
        case "SUBSCRIBE":
          await onSubscribe(frame);
          return;
        case "UNSUBSCRIBE":
          await onUnsubscribe(frame);
          return;
        case "ACK":
          router.ack(frame.headers.subscription ?? "", frame.headers.id ?? "");
          link.receipt(frame);
          return;
        case "NACK":
          router.nack(frame.headers.subscription ?? "", frame.headers.id ?? "");
          link.receipt(frame);
          return;
        case "DISCONNECT":
          link.receipt(frame);
          router.closeSession(sessionId);
          await lifecycle(definition.disconnect, frame);
          link.end();
          close();
          return;
        case "BEGIN":
        case "COMMIT":
        case "ABORT":
          throw new StompProtocolError("transactions are not supported", frame.command);
        default:
          throw new StompProtocolError(`unsupported command ${frame.command}`, frame.command);
      }
    };

    /**
     * Process one chunk of the stream, in order.
     * @param data bytes from the socket
     */
    const consume = async (data: Buffer): Promise<void> => {
      if (closed) {
        return;
      }
      let chunks: Array<FrameChunk>;
      try {
        chunks = buffer.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
      } catch (error) {
        await fail(error as Error);
        return;
      }
      for (const chunk of chunks) {
        if (chunk.kind === "heartbeat") {
          continue;
        }
        try {
          if (chunk.frame.command === "CONNECT" || chunk.frame.command === "STOMP") {
            await onConnect(chunk.frame);
            continue;
          }
          if (!connected) {
            throw new StompProtocolError(`received ${chunk.frame.command} before CONNECT`, chunk.frame.command);
          }
          if (!link.open) {
            return;
          }
          await dispatch(chunk.frame);
        } catch (error) {
          await fail(error as Error);
          return;
        }
      }
    };

    /** one frame at a time, in arrival order */
    let queue: Promise<void> = Promise.resolve();
    socket.on("message", (data: Buffer) => {
      queue = queue.then(() => consume(data));
    });
    socket.on("error", (error: Error) => logger.error({message: "websocket error occurred", error}));
    socket.on("close", () => {
      router.closeSession(sessionId);
      lifecycle(definition.disconnect)
        .catch(error => logger.error({message: "stomp disconnect hook failed", error}))
        .finally(() => {
          link.end();
          close();
        });
    });
  };

  server.on("connection", async (socket: any, request: IncomingMessage) => {
    try {
      await setUpConnection(socket, request);
    } catch (error) {
      /** a failure while building the connection must be visible, not an unhandled rejection */
      loggerOf().error({message: "stomp connection failed", error: (error as Error)?.message});
      socket.close();
    }
  });

  return mounted;
}
