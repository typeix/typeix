import {
  inArray,
  ModuleInjector,
  SyncModuleInjector,
  Injector,
  IProvider,
  SyncInjector,
  verifyProvider,
  verifyProviders,
  Logger,
  isFalsy,
  isTruthy,
  isObject,
  getTelemetry,
  runInTelemetrySpan,
  TelemetryContext,
  TelemetrySpan
} from "@typeix/resty";
import {IModuleMetadata, SocketDefinition} from "../interfaces";
import {ISocketControllerOptions, WebSocketController, Subscribe} from "../decorators";
import {ServerConfig} from "../servers/server";
import {WebSocket, WebSocketServer} from "ws";
import {IncomingMessage, Server as HTTPServer} from "http";
import {Server as HTTPSServer} from "https";
import {EVENT_ARG, EVENT_ARGS} from "../decorators/events";
import {IMetadata} from "@typeix/metadata";


/**
 * @since 8.4.0
 * @function
 * @name getSocketDefinitions
 * @param {ModuleInjector} moduleInjector ModuleInjector
 * @returns {ModuleInjector}
 *
 * @description
 * Use httpServer function to httpServer an Module.
 */
export function getSocketDefinitions(moduleInjector: SyncModuleInjector | ModuleInjector): Array<SocketDefinition> {
  let routeDefinitions: Array<SocketDefinition> = [];
  moduleInjector.getAllMetadata().forEach((moduleMetadata: IModuleMetadata, module: Function) => {
    verifyProviders(moduleMetadata.controllers ?? [])
      .filter((provider: IProvider) => Injector.Sync.getAllMetadataForTarget(provider).find(item => item.decorator === WebSocketController))
      .forEach((provider: IProvider) => {
        let allControllerMetadata = Injector.Sync.getAllMetadataForTarget(provider);
        let controllerMetadata: ISocketControllerOptions = allControllerMetadata.find(item => item.decorator === WebSocketController)?.args;
        routeDefinitions.push({
          module: {
            provider: verifyProvider(module),
            metadata: moduleMetadata
          },
          controller: {
            provider,
            metadata: controllerMetadata
          },
          allControllerMetadata,
          events: allControllerMetadata.filter(item => inArray([Subscribe], item.decorator))
        });
      });
  });
  return routeDefinitions;
}

/**
 * @since 8.4.0
 * @function
 * @private
 * @name getSocketHandlerParams
 * @param {Injector | SyncInjector} injector Injector | SyncInjector
 * @param {SocketDefinition} socketDefinition SocketDefinition
 * @param {IMetadata} event IMetadata
 * @param {Array<any>} args Array<any>
 * @returns Array<any>
 *
 * @description
 * Returns socket handler parameters with correct injected values
 */
function getSocketHandlerParams(
  injector: Injector | SyncInjector,
  socketDefinition: SocketDefinition,
  event: IMetadata,
  args: any[]
): Array<any> {
  const actionParams = socketDefinition.allControllerMetadata.find(item =>
    item.propertyKey === event.propertyKey && item.metadataKey === "design:paramtypes"
  )?.args?.slice() ?? [];
  socketDefinition.allControllerMetadata.filter(item => item.propertyKey === event.propertyKey && item.type === "parameter")
    .forEach(item => {
      const paramType = item.designParam?.[item.paramIndex as number];
      switch (item.args.token) {
        case EVENT_ARGS:
          if (actionParams.length > 0) {
            actionParams.splice((item.paramIndex as number), 1, [...args]);
          } else {
            actionParams.push([...args]);
          }
          break;
        case EVENT_ARG:
          if (actionParams.length > 0) {
            actionParams.splice((item.paramIndex as number), 1, args.find(i => i.constructor === paramType));
          } else {
            actionParams.push(args.find(i => i.constructor === paramType));
          }
          break;
        case null:
        case undefined:
          if (actionParams.length > 0) {
            actionParams.splice((item.paramIndex as number), 1, injector.get(paramType));
          } else {
            actionParams.push(injector.get(paramType));
          }
          break;
        default:
          if (actionParams.length > 0) {
            actionParams.splice((item.paramIndex as number), 1, injector.get(item.args.token));
          } else {
            actionParams.push(injector.get(item.args.token));
          }
          break;
      }
    });
  return actionParams;
}
/**
 * @since 8.4.0
 * @function
 * @name createSocketHandler
 * @param {HTTPServer | HTTPSServer} httpServer HTTPServer | HTTPSServer
 * @param {Injector} socketInjector Injector
 * @param {SocketDefinition} socketDefinition SocketDefinition
 * @param {ServerConfig} config ServerConfig
 * @returns {ModuleInjector}
 *
 * @description
 * Use httpServer function to httpServer an Module.
 */
export async function createSocketHandler(
  httpServer: HTTPServer | HTTPSServer,
  socketInjector: SyncInjector | Injector,
  socketDefinition: SocketDefinition,
  config: ServerConfig
): Promise<WebSocketServer> {
  const KEEP_ALIVE = "@typeix:isAlive";
  const SOCKET_KEY = "@typeix:sec-websocket-key";
  const server: WebSocketServer = new WebSocketServer({
    ...socketDefinition?.controller?.metadata?.socketOptions,
    server: httpServer
  });
  server.on("connection", async (socket: WebSocket, request: IncomingMessage) => {
    Reflect.set(socket, KEEP_ALIVE, true);
    Reflect.set(socket, SOCKET_KEY, request.headers["sec-websocket-key"]);
    const providers = [
      {
        provide: IncomingMessage,
        useValue: request
      },
      {
        provide: WebSocket,
        useValue: socket
      },
      ...verifyProviders(socketDefinition.controller.metadata.providers ?? [])
    ];
    const injector = config?.useSyncInjector ?
      Injector.Sync.createAndResolveChild(<SyncInjector>socketInjector, socketDefinition.controller.provider, providers) :
      await Injector.createAndResolveChild(<Injector>socketInjector, socketDefinition.controller.provider, providers);
    const controllerRef = injector.get(socketDefinition.controller.provider.provide);
    const logger = injector.get(Logger);
    const telemetry = getTelemetry(injector) ?? getTelemetry(socketInjector);
    const controllerName = socketDefinition.controller.provider?.provide?.name;
    let connectionSpan: TelemetrySpan | undefined;
    let connectionContext: TelemetryContext | undefined;
    if (telemetry !== undefined) {
      try {
        connectionSpan = telemetry.startSpan("ws connection", {
          kind: "server",
          attributes: {
            "network.protocol.name": "ws",
            "typeix.socket.controller": controllerName
          }
        });
        connectionContext = connectionSpan?.context?.() ?? {value: connectionSpan};
      } catch {
        connectionSpan = undefined;
        connectionContext = undefined;
      }
    }
    socket.on("error", err => logger.error({message: "websocket error occurred", error: err}));
    socket.on("pong", () => Reflect.set(socket, KEEP_ALIVE, true));
    socket.on("close", () => {
      logger.debug({message: "close websocket", SOCKET_KEY: Reflect.get(socket, SOCKET_KEY)});
      socket.removeAllListeners();
      injector.destroy();
      Reflect.set(socket, KEEP_ALIVE, false);
      try {
        connectionSpan?.setStatus({code: "ok"});
        connectionSpan?.end();
      } catch {
        /** telemetry must never change the socket lifecycle */
      }
    });
    for (const event of socketDefinition.events) {
      const eventName = String(event.args.name);
      socket.on(event.args.name, async (...args: any[]) => {
        const run = async (): Promise<void> => {
          const actionParams = getSocketHandlerParams(injector, socketDefinition, event, args);
          const result = await Reflect.get(controllerRef, event.propertyKey as string | symbol).apply(
            controllerRef,
            actionParams
          );
          if (isTruthy(result) && Buffer.isBuffer(result)) {
            socket.send(result);
          } else if (isTruthy(result) && isObject(result)) {
            socket.send(JSON.stringify(result));
          }
        };
        await runInTelemetrySpan(
          telemetry,
          `ws.event ${eventName}`,
          {
            kind: "internal",
            ...(connectionContext === undefined ? {} : {parent: connectionContext}),
            attributes: {
              "network.protocol.name": "ws",
              "typeix.socket.event": eventName,
              "typeix.socket.controller": controllerName
            }
          },
          run
        );
      });
    }
  });
  const interval = setInterval(function ping() {
    server.clients.forEach((socket: WebSocket) => {
      if (isFalsy(Reflect.get(socket, KEEP_ALIVE))) {
        return socket.terminate();
      }
      Reflect.set(socket, KEEP_ALIVE, false);
      socket.ping(JSON.stringify({
        "sec-websocket-key": Reflect.get(socket, SOCKET_KEY),
        "time": Date.now()
      }));
    });
  }, config?.hartBeatTimeout ?? 30000);
  httpServer.on("close", () => {
    clearInterval(interval);
    server.clients.forEach(
      (socket: WebSocket) => isTruthy(Reflect.get(socket, KEEP_ALIVE)) ? socket.terminate() : false
    );
    server.close();
  });
  return server;
}
