import {
  CONNECT,
  Controller,
  DELETE,
  GET,
  HEAD,
  OnError,
  OPTIONS,
  PATCH,
  POST,
  PUT,
  TRACE
} from "@typeix/resty";
import {Module as TypeixModule} from "@typeix/modules";
import {verifyProviders} from "@typeix/di";
import {getAllMetadataForTarget, getClassMetadata} from "@typeix/metadata";
import {isDefined} from "@typeix/utils";
import {RouteLike} from "./operation-builder";

const REST_DECORATORS: Array<Function> = [GET, HEAD, POST, PUT, DELETE, CONNECT, OPTIONS, TRACE, PATCH, OnError];

/**
 * Walk an application module graph and collect rest routes without booting the server.
 *
 * Used by the build time path (`SwaggerModule.createDocument`), runtime docs are
 * generated from `getRouteDefinitions` so the document always matches the router.
 *
 * @param RootModule
 */
export function scanRoutes(RootModule: Function): Array<RouteLike> {
  const result: Array<RouteLike> = [];
  const visited = new Set<Function>();
  const walk = (moduleClass: Function): void => {
    if (!isDefined(moduleClass) || visited.has(moduleClass)) {
      return;
    }
    visited.add(moduleClass);
    const metadata = getClassMetadata(TypeixModule, moduleClass)?.args;
    if (!metadata) {
      return;
    }
    const moduleProvider = verifyProviders([moduleClass])[0];
    for (const provider of verifyProviders(metadata.controllers ?? [])) {
      const allControllerMetadata = getAllMetadataForTarget(provider.provide);
      const controllerMetadata = allControllerMetadata.find(item => item.decorator === Controller)?.args;
      if (!controllerMetadata) {
        continue;
      }
      for (const record of allControllerMetadata) {
        if (record.type !== "method" && record.type !== "static") {
          continue;
        }
        if (record.decorator === undefined || REST_DECORATORS.indexOf(record.decorator) === -1) {
          continue;
        }
        result.push({
          module: {provider: moduleProvider, metadata},
          controller: {provider, metadata: controllerMetadata},
          allControllerMetadata,
          method: record
        });
      }
    }
    for (const imported of verifyProviders(metadata.imports ?? [])) {
      walk(imported.provide ?? imported.useClass);
    }
  };
  walk(RootModule);
  return result;
}
