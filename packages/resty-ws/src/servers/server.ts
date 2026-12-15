import {ModuleInjector, SyncModuleInjector, Logger} from "@typeix/resty";
import {Server as HTTPServer} from "http";
import {Server as HTTPSServer} from "https";
import {createSocketHandler, getSocketDefinitions} from "../helpers";
import {mergeWebSocketConfiguration, webSocketConfigurationOf} from "../decorators/configuration";

/**
 * @since 8.4.0
 * @interface
 * @name ServerConfig
 * @description
 * Socket Server Config
 */
export interface ServerConfig {
  hartBeatTimeout?: number;
  useSyncInjector?: boolean;
}

/**
 * @since 8.4.0
 * @function
 * @name pipeWebSocket
 * @param {Server} server Server
 * @param {Function} Class module, carrying `@WebSocketConfiguration`
 * @param {ServerConfig} explicit configuration merged over the decorator, wins per key
 * @returns {ModuleInjector}
 *
 * @description
 * Use httpServer function to httpServer an Module.
 *
 * Configuration comes from `@WebSocketConfiguration` on the root module. The third argument is
 * optional and is merged over it.
 */
export async function pipeWebSocket(
  server: HTTPServer | HTTPSServer,
  Class: Function,
  explicit?: ServerConfig
): Promise<SyncModuleInjector | ModuleInjector> {
  const MODULE_INJECTOR = "@typeix:moduleInjector";
  if (!Reflect.has(Class, MODULE_INJECTOR)) {
    throw new Error("Rest application server must be initialized, please use await pipeServer(server, Application) first");
  }
  /** decorator values first, so the explicit argument overrides them per key */
  const config = mergeWebSocketConfiguration(webSocketConfigurationOf(Class), explicit);
  const moduleInjector = Reflect.get(Class, MODULE_INJECTOR);
  const injector = moduleInjector.getInjector(Class);
  const logger = injector.get(Logger);
  const logControllers = logger.isLevelEnabled("debug");
  for (const def of getSocketDefinitions(moduleInjector)) {
    const socketInjector = moduleInjector.getInjector(def.module!.provider);
    /** per controller logging is debug level, see the same decision in resty pipeServer */
    if (logControllers) {
      logger.debug(`Create socket for controller ${def.controller.provider.provide.name}`);
    }
    await createSocketHandler(server, socketInjector, def, config);
  }
  return moduleInjector;
}
