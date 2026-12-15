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

  it("should keep first-match wins across indexed buckets in registration order", async () => {
    add(router, {path: "/api/<id>", method: "GET", handler: () => "param-first"});
    add(router, {path: "/api/static", method: "GET", handler: () => "static-second"});
    const first = await router.parseRequest(new Injector(), "/api/static", "GET", {});
    expect(callHandler(first)).toBe("param-first");

    const other = new Router();
    add(other, {path: "/api/static", method: "GET", handler: () => "static-first"});
    add(other, {path: "/api/<id>", method: "GET", handler: () => "param-second"});
    const second = await other.parseRequest(new Injector(), "/api/static", "GET", {});
    expect(callHandler(second)).toBe("static-first");
  });

  it("should keep catch-all routes as always-checked candidates in registration order", async () => {
    add(router, {path: "*", method: "GET", handler: () => "catch-all"});
    add(router, {path: "/api/users", method: "GET", handler: () => "users"});
    const first = await router.parseRequest(new Injector(), "/api/users", "GET", {});
    expect(callHandler(first)).toBe("catch-all");

    const other = new Router();
    add(other, {path: "/api/users", method: "GET", handler: () => "users"});
    add(other, {path: "*", method: "GET", handler: () => "catch-all"});
    const matched = await other.parseRequest(new Injector(), "/api/users", "GET", {});
    expect(callHandler(matched)).toBe("users");
    const fallback = await other.parseRequest(new Injector(), "/elsewhere", "GET", {});
    expect(callHandler(fallback)).toBe("catch-all");
  });

  it("should keep matching regex-wildcard literal segments like the route parser", async () => {
    add(router, {path: "/v1.0/items", method: "GET", handler: () => "dotted"});
    expect(callHandler(await router.parseRequest(new Injector(), "/v1X0/items", "GET", {}))).toBe("dotted");
  });

  it("should keep matching inline regex and path catch-all parameters behind a literal prefix", async () => {
    add(router, {path: "/home/<id:(\\d+)>", method: "GET", handler: () => "numeric"});
    add(router, {path: "/assets/<file:(.*)>", method: "GET", handler: () => "assets"});
    const numeric = await router.parseRequest(new Injector(), "/home/123", "GET", {});
    expect(numeric.params).toEqual({id: "123"});
    expect(numeric.template).toBe("/home/<id:(\\d+)>");
    await expect(router.parseRequest(new Injector(), "/home/abc", "GET", {})).rejects.toThrow(/no route found/);
    const asset = await router.parseRequest(new Injector(), "/assets/css/main.css", "GET", {});
    expect(asset.params).toEqual({file: "css/main.css"});
  });

  it("should keep a custom rule with a config path as an always-checked candidate", async () => {
    class AlwaysMatch {
      async parseRequest(uri: URI, method: string): Promise<IResolvedRoute | null> {
        if (method !== "GET") {
          return null;
        }
        return {
          injector: undefined as any,
          handler: () => "custom-always",
          path: uri.pathname,
          url: uri,
          headers: {},
          method,
          params: {}
        };
      }
    }
    router.addRule(AlwaysMatch as any, {path: "/declared", method: "GET", handler: () => "declared"} as any);
    expect(callHandler(await router.parseRequest(new Injector(), "/completely-different", "GET", {}))).toBe("custom-always");
  });

  it("should resolve the last of 50 routes", async () => {
    for (let index = 0; index < 49; index += 1) {
      add(router, {path: `/api/r${index}/<id>`, method: "GET", handler: () => `r${index}`});
    }
    add(router, {path: "/api/users/<id>", method: "GET", handler: () => "users"});
    const result = await router.parseRequest(new Injector(), "/api/users/42", "GET", {});
    expect(callHandler(result)).toBe("users");
    expect(result.params).toEqual({id: "42"});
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
