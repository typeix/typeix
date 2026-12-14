import {getRegisteredRouteDescriptors, getRouteDefinitions, getRoutePath} from "@typeix/resty";
import {DocumentOptions} from "./options";
import {RouteLike} from "./operation-builder";

/**
 * Identity of a route for descriptor deduplication: HTTP verb plus resolved path.
 * @param definition a route definition or protocol descriptor
 */
function routeKey(definition: any): string {
  const verb = String(definition?.method?.decorator?.name ?? "").toLowerCase();
  const path = typeof definition?.path === "string" ?
    definition.path :
    getRoutePath(definition, definition?.module?.metadata?.path);
  return `${verb} ${path}`;
}

/**
 * Collect the route definitions of a booted application for document generation.
 *
 * Without `includeProtocolRoutes: true` this is exactly `getRouteDefinitions(moduleInjector)`,
 * so existing documents do not change. With it enabled, descriptors registered by protocol
 * pipes are appended, skipping any route an application controller already defines at the
 * same verb and path so the document never reports a duplicate or emits a duplicate diagnostic.
 *
 * @param moduleInjector the application module injector
 * @param options document options
 */
export function collectRouteDefinitions(
  moduleInjector: any,
  options: DocumentOptions = {}
): Array<RouteLike> {
  const base = getRouteDefinitions(moduleInjector) as Array<RouteLike>;
  if (options.includeProtocolRoutes !== true) {
    return base;
  }
  const seen = new Set(base.map(routeKey));
  const result = base.slice();
  for (const descriptor of getRegisteredRouteDescriptors(moduleInjector)) {
    const key = routeKey(descriptor);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(descriptor as RouteLike);
  }
  return result;
}
