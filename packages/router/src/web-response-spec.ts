import {Injector} from "@typeix/di";
import {Router} from "./router";
import {
  getRouteInfo,
  getTelemetry,
  ROUTE_INFO,
  TELEMETRY,
  writeWebResponse,
  writeWebStream,
  isWebReadableStream,
  isWebResponse
} from "./index";

function fakeTarget(): any {
  const listeners: Record<string, Array<Function>> = {};
  const target: any = {
    statusCode: 200,
    writableEnded: false,
    destroyed: false,
    chunks: [] as Array<any>,
    headers: {} as Record<string, any>,
    backpressure: false,
    setHeader(key: string, value: any): void {
      target.headers[key] = value;
    },
    getHeader(key: string): any {
      return target.headers[key];
    },
    once(event: string, handler: Function): void {
      listeners[event] = [...(listeners[event] ?? []), handler];
    },
    removeListener(event: string, handler: Function): void {
      listeners[event] = (listeners[event] ?? []).filter(item => item !== handler);
    },
    emit(event: string, ...args: Array<any>): void {
      for (const handler of (listeners[event] ?? []).slice()) {
        handler(...args);
      }
    },
    write(chunk: any): boolean {
      target.chunks.push(chunk);
      if (target.backpressure) {
        target.backpressure = false;
        setImmediate(() => target.emit("drain"));
        return false;
      }
      return true;
    },
    end(chunk?: any): void {
      if (chunk !== undefined) {
        target.chunks.push(chunk);
      }
      target.writableEnded = true;
    }
  };
  return target;
}

function streamOf(chunks: Array<any>, onCancel?: () => void): any {
  return new ReadableStream({
    start(controller): void {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
    cancel(): void {
      onCancel?.();
    }
  });
}

function bodyText(target: any): string {
  return target.chunks.map((chunk: any) => Buffer.isBuffer(chunk) ? chunk.toString() : String(chunk)).join("");
}

describe("web response helpers", () => {

  it("should identify web values", () => {
    expect(isWebResponse(new Response("x"))).toBe(true);
    expect(isWebResponse({})).toBe(false);
    expect(isWebReadableStream(new ReadableStream())).toBe(true);
    expect(isWebReadableStream({})).toBe(false);
  });

  it("should write a Response with headers, cookies and body", async () => {
    const target = fakeTarget();
    const headers: any = new Headers();
    headers.set("x-test", "1");
    headers.append("set-cookie", "a=1");
    headers.append("set-cookie", "b=2");
    const source = {
      status: 201,
      headers,
      body: new Response("hello").body
    };
    await writeWebResponse(target, source);
    expect(target.statusCode).toBe(201);
    expect(target.headers["x-test"]).toBe("1");
    expect(target.headers["set-cookie"]).toEqual(["a=1", "b=2"]);
    expect(bodyText(target)).toBe("hello");
    expect(target.writableEnded).toBe(true);
  });

  it("should write a Response without getSetCookie and with no body", async () => {
    const target = fakeTarget();
    const source = {
      status: 204,
      headers: {
        forEach(callback: (value: string, key: string) => void): void {
          callback("1", "x-plain");
          callback("ignored", "Set-Cookie");
        }
      },
      body: null
    };
    await writeWebResponse(target, source);
    expect(target.statusCode).toBe(204);
    expect(target.headers["x-plain"]).toBe("1");
    expect(target.headers["set-cookie"]).toBeUndefined();
    expect(target.writableEnded).toBe(true);
    await writeWebResponse(target, source);
    expect(target.writableEnded).toBe(true);
  });

  it("should cancel the body when the target already ended", async () => {
    const target = fakeTarget();
    target.writableEnded = true;
    let cancelled = false;
    const body = streamOf(["x"], () => {
      cancelled = true;
    });
    await writeWebResponse(target, {status: 200, headers: new Headers(), body});
    expect(cancelled).toBe(true);
  });

  it("should cancel a non-stream body safely when the target ended", async () => {
    const target = fakeTarget();
    target.writableEnded = true;
    await writeWebResponse(target, {status: 200, body: {}});
    expect(target.writableEnded).toBe(true);
    const other = fakeTarget();
    other.writableEnded = true;
    await writeWebResponse(other, {status: 200});
    expect(other.writableEnded).toBe(true);
  });

  it("should write a Response without headers", async () => {
    const target = fakeTarget();
    await writeWebResponse(target, {status: 202, body: null});
    expect(target.statusCode).toBe(202);
    expect(target.writableEnded).toBe(true);
  });

  it("should pump streams with backpressure, string chunks and content type", async () => {
    const target = fakeTarget();
    target.backpressure = true;
    target.setHeader("content-type", "application/json");
    await writeWebStream(target, streamOf([new Uint8Array([97]), "b"]), "text/plain");
    expect(bodyText(target)).toBe("ab");
    expect(target.headers["content-type"]).toBe("application/json");
    expect(target.writableEnded).toBe(true);

    const second = fakeTarget();
    await writeWebStream(second, streamOf([new Uint8Array([99])]), "application/octet-stream");
    expect(second.headers["content-type"]).toBe("application/octet-stream");
  });

  it("should resolve backpressure when the stream ends or target closes", async () => {
    const target = fakeTarget();
    target.destroyed = true;
    target.backpressure = true;
    await writeWebStream(target, streamOf(["a"]));
    expect(bodyText(target)).toBe("a");

    const closing = fakeTarget();
    closing.write = (chunk: any): boolean => {
      closing.chunks.push(chunk);
      setImmediate(() => closing.emit("close"));
      return false;
    };
    await writeWebStream(closing, streamOf(["a"]));
    expect(closing.chunks).toEqual(["a"]);

    const endedDuringWrite = fakeTarget();
    endedDuringWrite.write = (chunk: any): boolean => {
      endedDuringWrite.chunks.push(chunk);
      endedDuringWrite.writableEnded = true;
      return false;
    };
    await writeWebStream(endedDuringWrite, streamOf(["a"]));
    expect(endedDuringWrite.chunks).toEqual(["a"]);
  });

  it("should cancel a stream when the client disconnects mid-flight and when already ended", async () => {
    let cancelled = false;
    const target = fakeTarget();
    const originalWrite = target.write.bind(target);
    let first = true;
    target.write = (chunk: any): boolean => {
      const result = originalWrite(chunk);
      if (first) {
        first = false;
        target.emit("close");
      }
      return result;
    };
    await writeWebStream(target, streamOf([new Uint8Array([97]), new Uint8Array([98])], () => {
      cancelled = true;
    }));
    expect(cancelled).toBe(true);

    let endedCancelled = false;
    const endedTarget = fakeTarget();
    endedTarget.writableEnded = true;
    await writeWebStream(endedTarget, streamOf(["x"], () => {
      endedCancelled = true;
    }));
    expect(endedCancelled).toBe(true);
  });
});

describe("telemetry lookup", () => {

  it("should walk the parent chain and the shared injector", () => {
    const telemetry = {startSpan: (): any => ({})};
    const shared = new Injector();
    shared.set(TELEMETRY, telemetry);
    const middle = new Injector(shared);
    const leaf = new Injector(middle);
    expect(getTelemetry(leaf)).toBe(telemetry);
    expect(getTelemetry(undefined)).toBeUndefined();
    expect(getTelemetry({})).toBeUndefined();

    const routeInfo = {controller: "C", handler: "h"};
    middle.set(ROUTE_INFO, routeInfo);
    expect(getRouteInfo(leaf)).toBe(routeInfo);
    expect(getRouteInfo(leaf)).toEqual(routeInfo);
    expect(getRouteInfo({})).toBeUndefined();
    expect(getTelemetry({getSharedInjector: () => shared})).toBe(telemetry);
    expect(getTelemetry({getSharedInjector: () => undefined})).toBeUndefined();
  });

  it("should survive a throwing injector or a cyclic parent chain", () => {
    const throwing = {
      has(): boolean {
        throw new Error("broken");
      },
      getParent(): any {
        return undefined;
      }
    };
    expect(getTelemetry(throwing)).toBeUndefined();
    const cyclic: any = {
      has: (): boolean => false,
      getParent: (): any => cyclic
    };
    expect(getTelemetry(cyclic)).toBeUndefined();
  });
});

describe("Router telemetry", () => {

  function fakeTelemetry(): {telemetry: any; spans: Array<any>} {
    const spans: Array<any> = [];
    return {
      spans,
      telemetry: {
        startSpan(name: string, options: any): any {
          const span: any = {
            name,
            options,
            attributes: {...(options?.attributes ?? {})},
            status: undefined,
            exception: undefined,
            ended: false,
            setAttribute(key: string, value: any): void {
              span.attributes[key] = value;
            },
            recordException(error: unknown): void {
              span.exception = error;
            },
            setStatus(status: any): void {
              span.status = status;
            },
            end(): void {
              span.ended = true;
            }
          };
          spans.push(span);
          return span;
        }
      }
    };
  }

  function fakeResponse(): any {
    return {
      statusCode: 200,
      writableEnded: false,
      body: undefined,
      end(chunk?: any): void {
        this.writableEnded = true;
        this.body = chunk;
      }
    };
  }

  it("should start a span, set route attributes from ROUTE_INFO and end it", async () => {
    const router = (await Injector.createAndResolve(Router, [])).get(Router) as Router;
    const {telemetry, spans} = fakeTelemetry();
    const routeInjector = new Injector();
    routeInjector.set(TELEMETRY, telemetry);
    router.get("/span", (_injector: any) => {
      _injector.set(ROUTE_INFO, {controller: "SpanController", handler: "span"});
      return {ok: true};
    }, routeInjector);
    const response = fakeResponse();
    await router.requestHandler({url: "/span", method: "GET", headers: {}} as any, response, new Injector());
    expect(spans).toHaveLength(1);
    expect(spans[0].name).toContain("/span");
    expect(spans[0].attributes["typeix.controller"]).toBe("SpanController");
    expect(spans[0].attributes["typeix.handler"]).toBe("span");
    expect(spans[0].status).toEqual({code: "ok"});
    expect(spans[0].ended).toBe(true);
  });

  it("should record an exception and end the span when the handler throws", async () => {
    const router = (await Injector.createAndResolve(Router, [])).get(Router) as Router;
    const {telemetry, spans} = fakeTelemetry();
    const routeInjector = new Injector();
    routeInjector.set(TELEMETRY, telemetry);
    router.get("/fail", () => {
      throw new Error("handler exploded");
    }, routeInjector);
    router.onError("*", () => ({handled: true}));
    const response = fakeResponse();
    await router.requestHandler({url: "/fail", method: "GET", headers: {}} as any, response, new Injector());
    expect(spans.length).toBeGreaterThanOrEqual(1);
    expect(spans[0].exception).toBeInstanceOf(Error);
    expect(spans[0].status.code).toBe("error");
    expect(spans[0].ended).toBe(true);
  });

  it("should write native Response and ReadableStream route results", async () => {
    const router = (await Injector.createAndResolve(Router, [])).get(Router) as Router;
    router.get("/response", () => new Response("body", {status: 201}));
    router.get("/stream", () => streamOf([new Uint8Array([97]), "b"]));
    const response = fakeTarget();
    await router.requestHandler({url: "/response", method: "GET", headers: {}} as any, response, new Injector());
    expect(response.statusCode).toBe(201);
    expect(bodyText(response)).toBe("body");
    const streamed = fakeTarget();
    await router.requestHandler({url: "/stream", method: "GET", headers: {}} as any, streamed, new Injector());
    expect(bodyText(streamed)).toBe("ab");
    expect(streamed.headers["content-type"]).toBe("application/octet-stream");
  });

  it("should survive a telemetry provider whose startSpan throws", async () => {
    const router = (await Injector.createAndResolve(Router, [])).get(Router) as Router;
    const routeInjector = new Injector();
    routeInjector.set(TELEMETRY, {
      startSpan(): any {
        throw new Error("tracer exploded");
      }
    });
    router.get("/ok", () => ({ok: true}), routeInjector);
    const response = fakeResponse();
    const result = await router.requestHandler(
      {url: "/ok", method: "GET", headers: {}} as any,
      response,
      new Injector()
    );
    expect(result).toEqual({ok: true});
  });

  it("should answer without a span when no telemetry provider is published", async () => {
    const router = (await Injector.createAndResolve(Router, [])).get(Router) as Router;
    router.get("/plain", () => ({plain: true}));
    const response = fakeResponse();
    const result = await router.requestHandler(
      {url: "/plain", method: "GET", headers: {}} as any,
      response,
      new Injector()
    );
    expect(result).toEqual({plain: true});
    expect(response.writableEnded).toBe(true);
  });
});
