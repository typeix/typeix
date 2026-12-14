import {RouteDefinition} from "../interfaces";

/**
 * Optional documentation hints a protocol pipe can attach to a route descriptor.
 *
 * Every field is optional: a descriptor built by `@typeix/resty-ai` or
 * `@typeix/resty-graphql` only fills what the protocol actually knows, and
 * `@typeix/resty-swagger` falls back to its normal metadata inference for the rest.
 *
 * @since 9.8.0
 */
export interface RouteDocumentation {
  summary?: string;
  description?: string;
  tags?: Array<string>;
  /** media types the route produces, e.g. `text/event-stream` for a streamed AI route */
  produces?: Array<string>;
  hidden?: boolean;
}

/**
 * A route registered by a protocol pipe, in the shape both the router and the
 * OpenAPI document builder understand.
 *
 * `path` is the resolved path the router serves, when the descriptor knows it, and takes
 * precedence over the path composed from module, controller and method metadata.
 *
 * @since 9.8.0
 */
export interface RouteDescriptor extends RouteDefinition {
  path?: string;
  /** protocol that owns the route: `"rest"`, `"ai"`, `"graphql"`, ... */
  protocol?: string;
  documentation?: RouteDocumentation;
}

/**
 * @since 9.8.0
 * @const
 * @name ROUTE_REGISTRY
 *
 * Injector token of the shared {@link RouteRegistry}.
 */
export const ROUTE_REGISTRY = "@typeix:routeRegistry";

/**
 * @since 9.8.0
 * @class
 * @name RouteRegistry
 *
 * @description
 * Collects route descriptors registered by protocol pipes.
 *
 * Published on the shared injector, so every package that boots the same application writes to
 * and reads from the same registry. The version counter lets readers cache a generated document
 * and rebuild it only after a protocol registered or replaced its routes.
 */
export class RouteRegistry {
  private readonly descriptors: Array<RouteDescriptor> = [];
  private sources: Map<string, Array<RouteDescriptor>> = new Map();
  private revision = 0;

  /**
   * Register or replace the descriptors of one source.
   *
   * A second call for the same source replaces its previous descriptors, so a protocol mounted
   * again on another path does not leave stale entries behind.
   *
   * @param source the registering protocol
   * @param descriptors the routes of that protocol
   */
  add(source: string, descriptors: Array<RouteDescriptor>): void {
    this.sources.set(source, descriptors.slice());
    this.rebuild();
  }

  /**
   * Remove the descriptors of one source.
   * @param source the registering protocol
   */
  remove(source: string): void {
    if (this.sources.delete(source)) {
      this.rebuild();
    }
  }

  /**
   * Every registered descriptor, in registration order.
   */
  all(): Array<RouteDescriptor> {
    return this.descriptors.slice();
  }

  /**
   * Monotonic counter bumped whenever descriptors change.
   */
  get version(): number {
    return this.revision;
  }

  private rebuild(): void {
    this.descriptors.length = 0;
    for (const list of this.sources.values()) {
      this.descriptors.push(...list);
    }
    this.revision++;
  }
}

/**
 * Get the route registry of a module injector, when one was published.
 * @param moduleInjector the application module injector
 * @since 9.8.0
 */
export function getRouteRegistry(moduleInjector: any): RouteRegistry | undefined {
  if (moduleInjector === undefined || moduleInjector === null) {
    return undefined;
  }
  const shared = typeof moduleInjector.getSharedInjector === "function" ?
    moduleInjector.getSharedInjector() :
    undefined;
  if (shared === undefined || shared === null) {
    return undefined;
  }
  return shared.has(ROUTE_REGISTRY) ? shared.get(ROUTE_REGISTRY) : undefined;
}

/**
 * Register descriptors on the shared registry of a module injector.
 *
 * The registry is created on the shared injector when the application did not publish one, which
 * keeps a package working against a graph built before the registry existed.
 *
 * @param moduleInjector the application module injector
 * @param source the registering protocol
 * @param descriptors the routes of that protocol
 * @since 9.8.0
 */
export function registerRouteDescriptors(
  moduleInjector: any,
  source: string,
  descriptors: Array<RouteDescriptor>
): void {
  const shared = moduleInjector?.getSharedInjector?.();
  if (shared === undefined || shared === null) {
    return;
  }
  let registry: RouteRegistry;
  if (shared.has(ROUTE_REGISTRY)) {
    registry = shared.get(ROUTE_REGISTRY);
  } else {
    registry = new RouteRegistry();
    shared.set(ROUTE_REGISTRY, registry);
  }
  registry.add(source, descriptors);
}

/**
 * Read the descriptors registered on a module injector, or an empty list when there are none.
 * @param moduleInjector the application module injector
 * @since 9.8.0
 */
export function getRegisteredRouteDescriptors(moduleInjector: any): Array<RouteDescriptor> {
  return getRouteRegistry(moduleInjector)?.all() ?? [];
}
