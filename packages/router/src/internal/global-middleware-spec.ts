import {Server} from "net";
import {Injector} from "@typeix/di";
import {Router} from "../router";
import {
  GlobalMiddlewareContext,
  createGlobalMiddleware,
  getRegisteredGlobalMiddleware,
  registerGlobalMiddleware,
  runGlobalMiddleware
} from "./global-middleware";

class FakeRequest {
  url: string;
  method: string;
  headers: Record<string, any> = {};

  constructor(url: string, method: string) {
    this.url = url;
    this.method = method;
  }
}

class FakeResponse {
  statusCode = 200;
  writableEnded = false;
  body: any;

  on(): void {
    /** finish listener not needed for the fake response */
  }

  end(chunk?: any): void {
    this.body = chunk;
    this.writableEnded = true;
  }
}

function fakeRequest(url: string, method = "GET"): any {
  return new FakeRequest(url, method);
}

function fakeResponse(): any {
  return new FakeResponse();
}

describe("internal global middleware", () => {

  it("should not expose the global middleware API from the public package root", () => {
    const root = require("../index");
    expect(root.createGlobalMiddleware).toBeUndefined();
    expect(root.registerGlobalMiddleware).toBeUndefined();
    expect(root.runGlobalMiddleware).toBeUndefined();
    expect(root.getRegisteredGlobalMiddleware).toBeUndefined();
  });

  it("should brand and register telemetry middleware per router instance", () => {
    const router: any = {};
    const other: any = {};
    const middleware = async (): Promise<void> => undefined;
    registerGlobalMiddleware(router, createGlobalMiddleware("telemetry", middleware));
    expect(getRegisteredGlobalMiddleware(router)).toEqual([middleware]);
    expect(getRegisteredGlobalMiddleware(other)).toEqual([]);
  });

  it("should reject an invalid owner, a non-function and an unbranded descriptor", () => {
    const middleware = async (): Promise<void> => undefined;
    expect(() => createGlobalMiddleware("security" as any, middleware)).toThrow(/only telemetry/);
    expect(() => createGlobalMiddleware("telemetry", null as any)).toThrow(/must be a function/);
    expect(() => registerGlobalMiddleware(null as any, createGlobalMiddleware("telemetry", middleware)))
      .toThrow(/requires a Router instance/);
    expect(() => registerGlobalMiddleware({}, null as any)).toThrow(/only branded telemetry/);
    expect(() => registerGlobalMiddleware({}, {owner: "telemetry", middleware} as any))
      .toThrow(/only branded telemetry/);
    expect(() => registerGlobalMiddleware({}, {owner: "other", middleware} as any))
      .toThrow(/only branded telemetry/);
  });

  it("should run the chain outermost first and share the context", async () => {
    const order: Array<string> = [];
    const context = {injector: new Injector()} as GlobalMiddlewareContext;
    const first = async (_context: GlobalMiddlewareContext, next: () => Promise<void>): Promise<void> => {
      order.push("first-before");
      await next();
      order.push("first-after");
    };
    const second = async (inner: GlobalMiddlewareContext, next: () => Promise<void>): Promise<void> => {
      order.push("second-before");
      inner.error = "captured";
      await next();
      order.push("second-after");
    };
    await runGlobalMiddleware([first, second], context, async () => {
      order.push("terminal");
    });
    expect(order).toEqual(["first-before", "second-before", "terminal", "second-after", "first-after"]);
    expect(context.error).toBe("captured");
  });

  it("should refuse next() called more than once", async () => {
    const middleware = async (_context: GlobalMiddlewareContext, next: () => Promise<void>): Promise<void> => {
      await next();
      await next();
    };
    await expect(runGlobalMiddleware(
      [middleware],
      {injector: new Injector()} as GlobalMiddlewareContext,
      async () => undefined
    )).rejects.toThrow(/next\(\) called multiple times/);
  });

  it("should run registered middleware around routing and expose route and response", async () => {
    const router = (await Injector.createAndResolve(Router, [])).get(Router) as Router;
    const order: Array<string> = [];
    let observed: any;
    let completed!: () => void;
    const done = new Promise<void>(resolve => {
      completed = resolve;
    });
    registerGlobalMiddleware(router, createGlobalMiddleware("telemetry", async (context, next) => {
      order.push("before");
      await next();
      order.push("after");
      observed = {
        path: context.route?.path,
        status: context.response.statusCode,
        error: context.error
      };
      completed();
    }));
    router.get("/mw", () => {
      order.push("handler");
      return {ok: true};
    });
    const server = new Server();
    router.pipe(server);
    const response = fakeResponse();
    server.emit("request", fakeRequest("/mw"), response);
    await done;
    expect(order).toEqual(["before", "handler", "after"]);
    expect(observed).toEqual({path: "/mw", status: 200, error: undefined});
    expect(response.body).toBe(JSON.stringify({ok: true}));
  });

  it("should run middleware for an unmatched route and expose the 404 status", async () => {
    const router = (await Injector.createAndResolve(Router, [])).get(Router) as Router;
    let observed: any;
    let completed!: () => void;
    const done = new Promise<void>(resolve => {
      completed = resolve;
    });
    registerGlobalMiddleware(router, createGlobalMiddleware("telemetry", async (context, next) => {
      await next();
      observed = {route: context.route, status: context.response.statusCode, error: context.error};
      completed();
    }));
    const server = new Server();
    router.pipe(server);
    const response = fakeResponse();
    server.emit("request", fakeRequest("/missing"), response);
    await done;
    expect(observed.route).toBeUndefined();
    expect(observed.status).toBe(404);
    expect(observed.error).toBeUndefined();
    expect(response.writableEnded).toBe(true);
  });

  it("should expose the handler error to the middleware", async () => {
    const router = (await Injector.createAndResolve(Router, [])).get(Router) as Router;
    let observed: any;
    let completed!: () => void;
    const done = new Promise<void>(resolve => {
      completed = resolve;
    });
    registerGlobalMiddleware(router, createGlobalMiddleware("telemetry", async (context, next) => {
      await next();
      observed = {
        message: context.error instanceof Error ? context.error.message : undefined,
        status: context.response.statusCode
      };
      completed();
    }));
    router.get("/fail", () => {
      throw new Error("handler broke");
    });
    const server = new Server();
    router.pipe(server);
    const response = fakeResponse();
    server.emit("request", fakeRequest("/fail"), response);
    await done;
    expect(observed.message).toBe("handler broke");
    expect(observed.status).toBe(404);
  });

  it("should let middleware short-circuit routing by not calling next", async () => {
    const router = (await Injector.createAndResolve(Router, [])).get(Router) as Router;
    let called = false;
    let completed!: () => void;
    const done = new Promise<void>(resolve => {
      completed = resolve;
    });
    registerGlobalMiddleware(router, createGlobalMiddleware("telemetry", async () => {
      completed();
    }));
    router.get("/mw", () => {
      called = true;
      return {ok: true};
    });
    const server = new Server();
    router.pipe(server);
    const response = fakeResponse();
    server.emit("request", fakeRequest("/mw"), response);
    await done;
    expect(called).toBe(false);
    expect(response.writableEnded).toBe(false);
  });

  it("should answer 500 when middleware throws", async () => {
    const router = (await Injector.createAndResolve(Router, [])).get(Router) as Router;
    registerGlobalMiddleware(router, createGlobalMiddleware("telemetry", async () => {
      throw new Error("middleware broke");
    }));
    const server = new Server();
    router.pipe(server);
    const response = fakeResponse();
    server.emit("request", fakeRequest("/mw"), response);
    await new Promise(resolve => setImmediate(resolve));
    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body)).toEqual({message: "middleware broke", statusCode: 500});
  });

  it("should expose a non-404 parse error to middleware", async () => {
    const router = (await Injector.createAndResolve(Router, [])).get(Router) as Router;
    let observed: any;
    let completed!: () => void;
    const done = new Promise<void>(resolve => {
      completed = resolve;
    });
    registerGlobalMiddleware(router, createGlobalMiddleware("telemetry", async (context, next) => {
      await next();
      observed = context.error;
      completed();
    }));
    class BrokenRule {
      async parseRequest(): Promise<any> {
        throw new Error("parse broke");
      }
    }
    router.addRule(BrokenRule as any);
    const server = new Server();
    router.pipe(server);
    const response = fakeResponse();
    server.emit("request", fakeRequest("/anything"), response);
    await done;
    expect(observed).toBeInstanceOf(Error);
    expect(observed.message).toBe("parse broke");
  });

  it("should answer 500 when middleware throws a RouterError", async () => {
    const router = (await Injector.createAndResolve(Router, [])).get(Router) as Router;
    const {RouterError} = await import("../router-error");
    registerGlobalMiddleware(router, createGlobalMiddleware("telemetry", async () => {
      throw new RouterError("middleware refused", 403);
    }));
    const server = new Server();
    router.pipe(server);
    const response = fakeResponse();
    server.emit("request", fakeRequest("/mw"), response);
    await new Promise(resolve => setImmediate(resolve));
    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toEqual({message: "middleware refused", statusCode: 403});
  });
});
