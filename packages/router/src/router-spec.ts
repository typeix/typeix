import {Router} from "./router";
import {Injectable, Injector, verifyProvider} from "@typeix/di";
import type {IRoute, IResolvedRoute, URI} from "./iroute";
import {RouterError} from "./router-error";
import {Server, Socket} from "net";
import {IncomingMessage, ServerResponse} from "http";
import {ResolvedRoute} from "./route-rule";

describe("Router", () => {

  let router: Router;
  const routeInjector = new Injector();

  function expectEqual(route, url, method, params) {
    expect(route.path).toBe(url);
    expect(route.method).toBe(method);
    expect(route.params).toEqual(params);
  }

  async function fireRequest(server: Server, url, method, headers = {}): Promise<any> {
    let request = new IncomingMessage(new Socket());
    request.url = url;
    request.method = method;
    request.headers = headers;
    let response = new ServerResponse(request);
    server.emit("request", request, response);
    return await new Promise(resolve => {
      process.nextTick(() => {
        response.emit("finish");
        resolve(1);
      });
    });
  }

  beforeEach(async () => {
    const injector = await Injector.createAndResolve(Router, []);
    router = injector.get(Router);
  });



  test("Parse request and create dynamic url", () => {

    @Injectable()
    class DynamicRule implements IRoute {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      parseRequest(uri: URI, method: string, headers: { [key: string]: any }): Promise<IResolvedRoute | null> {
        return Promise.resolve(null);
      }
    }

    router.addRule(DynamicRule);

    return router.parseRequest(routeInjector, "/", "GET", {}).then((data) => {
      let result = [];
      expect(data).toEqual(result);
    })
      .catch((error: RouterError) => {
        expect(error.getMessage()).toBe("Router.parseRequest: / no route found, method: GET");
      });
  });


  test("Parse request", () => {

    router.get("/home/<id:(\\d+)>", () => void 0);
    router.get("/home", () => void 0);
    router.get("*", () => void 0);
    router.post("/", () => void 0);
    router.post("/injector", () => void 0, new Injector());

    return Promise.all([
      router.parseRequest(routeInjector, "/", "POST", {}),
      router.parseRequest(routeInjector, "/authenticate", "GET", {}),
      router.parseRequest(routeInjector, "/home", "GET", {}),
      router.parseRequest(routeInjector, "/home/123", "GET", {})
    ]).then((data) => {
      let route1 = data.shift();
      let route2 = data.shift();
      let route3 = data.shift();
      let route4 = data.shift();
      expectEqual(route1, "/", "POST", {});
      expectEqual(route2, "/authenticate", "GET", {});
      expectEqual(route3, "/home", "GET", {});
      expectEqual(route4, "/home/123", "GET", {id: "123"});
    });
  });

  test("Should expose the matched rule instance and template", async () => {
    router.get("/users/<id>", () => void 0);
    const first = await router.parseRequest(routeInjector, "/users/1", "GET", {});
    const second = await router.parseRequest(routeInjector, "/users/2", "GET", {});
    expect(first.template).toBe("/users/<id>");
    expect(second.template).toBe("/users/<id>");
    expect(first.rule).toBeDefined();
    expect(second.rule).toBe(first.rule);
  });

  test("Should not mutate a frozen resolved route returned by a custom rule", async () => {
    const injector = new Injector();

    @Injectable()
    class FrozenRule implements IRoute {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      async parseRequest(uri: URI, method: string, headers: { [key: string]: any }): Promise<IResolvedRoute | null> {
        return Object.freeze({
          injector,
          handler: () => void 0,
          path: uri.pathname,
          url: uri,
          headers,
          method,
          params: {}
        }) as IResolvedRoute;
      }
    }

    router.addRule(FrozenRule);
    const route = await router.parseRequest(routeInjector, "/frozen", "GET", {});
    expect(route.path).toBe("/frozen");
    expect(route.rule).toBeUndefined();
  });

  test("Should add rules and execute", async () => {
    let count = 0;
    let obj = {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      handler: (injector: Injector, route: IResolvedRoute) => {
        count += 1;
        return Buffer.from("1");
      },
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      error: (injector: Injector, route: IResolvedRoute) => {
        count += 1;
        return {a: 1, b: 1};
      }
    };

    let spy = spyOn(obj, "handler").and.callThrough();
    let spy2 = spyOn(obj, "error").and.callThrough();

    router.addRules([
      {
        path: "/",
        method: "GET",
        handler: obj.handler.bind(obj)
      }
    ]);
    router.get("/end", () => {
      count += 1;
    });
    router.head("/", obj.handler.bind(obj));
    router.put("/", obj.handler.bind(obj));
    router.delete("/", obj.handler.bind(obj));
    router.connect("/", obj.handler.bind(obj));
    router.options("/", obj.handler.bind(obj));
    router.trace("/", obj.handler.bind(obj));
    router.patch("/", obj.handler.bind(obj));


    let server = new Server();
    router.pipe(server);

    await fireRequest(server, "/", "GET");


    expect(count).toBe(1);
    await fireRequest(server, "/", "HEAD");
    expect(count).toBe(2);
    await fireRequest(server, "/", "PUT");
    expect(count).toBe(3);
    await fireRequest(server, "/", "DELETE");
    expect(count).toBe(4);
    await fireRequest(server, "/", "CONNECT");
    expect(count).toBe(5);
    await fireRequest(server, "/", "OPTIONS");
    expect(count).toBe(6);
    await fireRequest(server, "/", "TRACE");
    expect(count).toBe(7);
    await fireRequest(server, "/", "PATCH");
    expect(count).toBe(8);

    router.onError("*", obj.error);
    await fireRequest(server, "/abc", "GET");
    expect(count).toBe(9);

    await fireRequest(server, "/end", "GET");
    expect(count).toBe(10);

    expect(spy).toHaveBeenCalledTimes(8);
    expect(spy2).toHaveBeenCalledTimes(1);


  });


  test("Should handle errors", async () => {
    let count = 0;
    let obj = {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      error: (injector: Injector, route: IResolvedRoute) => {
        count += 1;
        return {a: 1, b: 1};
      }
    };

    let spy = spyOn(obj, "error").and.callThrough();
    let server = new Server();
    router.pipe(server);
    router.onError("*", obj.error);
    await fireRequest(server, "/abc", "GET");
    expect(count).toBe(1);
    expect(spy).toHaveBeenCalledTimes(1);
  });


  test("Should handle ResolvedRoute", async () => {

    @Injectable()
    class A {
      @ResolvedRoute() route: IResolvedRoute;
    }

    let count = 0, resolvedRoute!: IResolvedRoute;
    let obj = {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      handler: async (injector: Injector, route: IResolvedRoute) => {
        const rule = await injector.createAndResolve(verifyProvider(A), []);
        resolvedRoute = rule.route;
        count += 1;
        return "1";
      }
    };

    let spy = spyOn(obj, "handler").and.callThrough();

    router.addRules([
      {
        path: "/",
        method: "GET",
        handler: obj.handler.bind(obj)
      }
    ]);


    let server = new Server();
    router.pipe(server);

    await fireRequest(server, "/", "GET");
    expect(count).toBe(1);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(resolvedRoute.path).toBe("/");
    expect(resolvedRoute.method).toBe("GET");
  });


  test("Should throw error", async () => {
    let count = 0;
    let obj = {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      handler: (injector: Injector, route: IResolvedRoute) => {
        count += 1;
        throw new RouterError("whatever", 500);
      }
    };

    let spy = spyOn(obj, "handler").and.callThrough();

    router.addRules([
      {
        path: "/",
        method: "GET",
        handler: obj.handler.bind(obj)
      }
    ]);


    let server = new Server();
    router.pipe(server);

    await fireRequest(server, "/", "GET");
    expect(count).toBe(1);
    expect(spy).toHaveBeenCalledTimes(1);

  });

  test("RouterError", () => {
    let obj = {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      handler: (injector: Injector, route: IResolvedRoute) => {
        return Buffer.from("1");
      },
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      error: (injector: Injector, route: IResolvedRoute) => {
        return {a: 1, b: 1};
      }
    };
    let err = new RouterError("Router", 500, obj);
    expect(err.getData()).toEqual(obj);
    expect(RouterError.from(new Error("Abc"), 500)).toBeInstanceOf(RouterError);
  });
});

