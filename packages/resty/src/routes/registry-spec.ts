import {Injector} from "@typeix/di";
import {
  getRegisteredRouteDescriptors,
  getRouteRegistry,
  registerRouteDescriptors,
  ROUTE_REGISTRY,
  RouteDescriptor,
  RouteRegistry
} from "./registry";

function listHandler(): void {
}

function descriptor(path: string): RouteDescriptor {
  return {
    controller: {provider: {provide: class {}}, metadata: {path: "/"}},
    allControllerMetadata: [],
    method: {decorator: listHandler, propertyKey: "list", type: "method", metadataKey: "m", args: {}},
    path
  };
}

describe("RouteRegistry", () => {

  it("should collect descriptors, replace a source and bump the version", () => {
    const registry = new RouteRegistry();
    expect(registry.version).toBe(0);
    registry.add("ai", [descriptor("/a")]);
    expect(registry.all().map(item => item.path)).toEqual(["/a"]);
    expect(registry.version).toBe(1);
    registry.add("ai", [descriptor("/a"), descriptor("/b")]);
    expect(registry.all().map(item => item.path)).toEqual(["/a", "/b"]);
    expect(registry.version).toBe(2);
    registry.add("graphql", [descriptor("/graphql")]);
    expect(registry.all().map(item => item.path)).toEqual(["/a", "/b", "/graphql"]);
    registry.remove("ai");
    expect(registry.all().map(item => item.path)).toEqual(["/graphql"]);
    registry.remove("missing");
    expect(registry.version).toBe(4);
  });

  it("should return a copy so callers cannot mutate the registry", () => {
    const registry = new RouteRegistry();
    registry.add("ai", [descriptor("/a")]);
    registry.all().push(descriptor("/injected"));
    expect(registry.all()).toHaveLength(1);
  });

  it("should publish and read descriptors on the shared injector", () => {
    const shared = new Injector();
    const moduleInjector = {getSharedInjector: (): Injector => shared};
    expect(getRouteRegistry(moduleInjector)).toBeUndefined();
    expect(getRegisteredRouteDescriptors(moduleInjector)).toEqual([]);
    registerRouteDescriptors(moduleInjector, "ai", [descriptor("/a")]);
    expect(shared.has(ROUTE_REGISTRY)).toBe(true);
    expect(getRegisteredRouteDescriptors(moduleInjector).map(item => item.path)).toEqual(["/a"]);
  });

  it("should ignore an injector without a shared injector", () => {
    expect(getRouteRegistry(undefined)).toBeUndefined();
    expect(() => registerRouteDescriptors({}, "ai", [descriptor("/a")])).not.toThrow();
    expect(getRegisteredRouteDescriptors({})).toEqual([]);
  });
});
