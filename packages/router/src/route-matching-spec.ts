import {Injector} from "@typeix/di";
import {IRoute, IResolvedRoute, URI} from "./iroute";
import {RouteRule} from "./route-rule";
import {Router} from "./router";
import {RouterError} from "./router-error";

/**
 * A custom rule with no config, used to prove the method index falls back to a full scan
 */
class MethodlessRoute implements IRoute {
  constructor(private matchPath: string) {
  }

  async parseRequest(uri: URI, method: string): Promise<IResolvedRoute | null> {
    if (uri.pathname === this.matchPath) {
      return {
        injector: undefined as any,
        handler: () => "custom",
        path: uri.pathname,
        url: uri,
        headers: {},
        method,
        params: {}
      };
    }
    return null;
  }
}

/**
 * A custom async rule, to prove the router still awaits thenables
 */
class AsyncRoute implements IRoute {
  async parseRequest(uri: URI, method: string): Promise<IResolvedRoute | null> {
    await Promise.resolve();
    if (uri.pathname === "/async") {
      return {
        injector: undefined as any,
        handler: () => "async",
        path: uri.pathname,
        url: uri,
        headers: {},
        method,
        params: {}
      };
    }
    return null;
  }
}

function callHandler(route: IResolvedRoute): any {
  return (route.handler as any)(undefined as any, undefined as any);
}

interface Config {
  path: string;
  method: string;
  handler?: () => any;
}

function add(router: Router, config: Config): void {
  router.addRule(RouteRule, {
    path: config.path,
    method: config.method,
    handler: config.handler ?? (() => config.path)
  } as any);
}

describe("Router matching", () => {

  let router: Router;

  beforeEach(() => {
    router = new Router();
  });

  it("should resolve a route synchronously", async () => {
    add(router, {path: "/users/<id>", method: "GET"});
    const result = await router.parseRequest(new Injector(), "/users/7", "GET", {});
    expect(result.params).toEqual({id: "7"});
    expect(result.handler(undefined as any, undefined as any)).toBe("/users/<id>");
  });

  it("should answer 404 with a RouterError", async () => {
    add(router, {path: "/users", method: "GET"});
    await expect(router.parseRequest(new Injector(), "/nope", "GET", {}))
      .rejects.toThrow(RouterError);
  });

  it("should match only the requested method", async () => {
    add(router, {path: "/items", method: "GET", handler: () => "get"});
    add(router, {path: "/items", method: "POST", handler: () => "post"});
    const get = await router.parseRequest(new Injector(), "/items", "GET", {});
    const post = await router.parseRequest(new Injector(), "/items", "POST", {});
    expect(get.handler(undefined as any, undefined as any)).toBe("get");
    expect(post.handler(undefined as any, undefined as any)).toBe("post");
  });

  it("should keep first rule wins inside a method", async () => {
    add(router, {path: "/a/<id>", method: "GET", handler: () => "first"});
    add(router, {path: "/a/<id>", method: "GET", handler: () => "second"});
    const result = await router.parseRequest(new Injector(), "/a/1", "GET", {});
    expect(result.handler(undefined as any, undefined as any)).toBe("first");
  });

  it("should answer 404 when the method has no rules at all", async () => {
    add(router, {path: "/only-get", method: "GET"});
    await expect(router.parseRequest(new Injector(), "/only-get", "DELETE", {}))
      .rejects.toThrow(/no route found/);
  });

  it("should see a rule added after the first request", async () => {
    add(router, {path: "/first", method: "GET"});
    expect(callHandler((await router.parseRequest(new Injector(), "/first", "GET", {})))).toBe("/first");

    add(router, {path: "/second", method: "GET", handler: () => "second"});
    expect(callHandler((await router.parseRequest(new Injector(), "/second", "GET", {})))).toBe("second");

    add(router, {path: "/third", method: "POST", handler: () => "third"});
    expect(callHandler((await router.parseRequest(new Injector(), "/third", "POST", {})))).toBe("third");
  });

  it("should fall back to a full scan for a custom rule without a method", async () => {
    add(router, {path: "/known", method: "GET"});
    router.addRule(MethodlessRoute as any);
    (router as any).routes.pop();
    /**
     * rebuild with the custom rule injected through the internal list, since addRule builds a
     * RouteRule from the config
     */
    (router as any).routes.push(Promise.resolve({
      injector: new Injector(),
      rule: new MethodlessRoute("/custom"),
      method: undefined
    }));
    (router as any).resolvedRoutes = undefined;

    const custom = await router.parseRequest(new Injector(), "/custom", "GET", {});
    expect(custom.handler(undefined as any, undefined as any)).toBe("custom");
    const known = await router.parseRequest(new Injector(), "/known", "GET", {});
    expect(known.handler(undefined as any, undefined as any)).toBe("/known");
  });

  it("should await a custom async rule", async () => {
    (router as any).routes.push(Promise.resolve({
      injector: new Injector(),
      rule: new AsyncRoute(),
      method: "GET"
    }));
    const result = await router.parseRequest(new Injector(), "/async", "GET", {});
    expect(result.handler(undefined as any, undefined as any)).toBe("async");
  });

  it("should preserve rule order across methods", async () => {
    add(router, {path: "/x", method: "POST", handler: () => "post"});
    add(router, {path: "/x", method: "GET", handler: () => "get-1"});
    add(router, {path: "/x", method: "GET", handler: () => "get-2"});
    expect(callHandler((await router.parseRequest(new Injector(), "/x", "GET", {})))).toBe("get-1");
    expect(callHandler((await router.parseRequest(new Injector(), "/x", "POST", {})))).toBe("post");
  });

  it("should expose one candidate per method after the index is built", async () => {
    add(router, {path: "/q1", method: "GET"});
    add(router, {path: "/q2", method: "GET"});
    add(router, {path: "/q3", method: "POST"});
    await router.parseRequest(new Injector(), "/q1", "GET", {});
    const index: Map<string, Array<any>> = (router as any).methodIndex;
    expect(index.get("GET")!.length).toBe(2);
    expect(index.get("POST")!.length).toBe(1);
  });
});
