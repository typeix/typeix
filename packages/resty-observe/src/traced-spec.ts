import {getAllMetadataForTarget, Injector, InterceptedRequest, TELEMETRY} from "@typeix/resty";
import {TracedRequest, TracedInterceptor} from "./traced";

function collector(): {telemetry: any; spans: Array<any>} {
  const spans: Array<any> = [];
  return {
    spans,
    telemetry: {
      startSpan(name: string, options: any): any {
        const span = {
          name,
          options,
          attributes: {...(options?.attributes ?? {})},
          status: undefined as any,
          exception: undefined as any,
          ended: 0,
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
            span.ended++;
          }
        };
        spans.push(span);
        return span;
      }
    }
  };
}

function intercepted(injector: Injector, args: any, handler: () => any): InterceptedRequest {
  return {
    handler,
    injector,
    args,
    route: {params: {id: "ORD-1"}, url: {searchParams: new URLSearchParams("debug=true")}},
    request: {headers: {"x-test": "1"}},
    response: {}
  } as any;
}

describe("TracedInterceptor", () => {

  it("should wrap the handler in a span with kind, start attributes and result attributes", async () => {
    const {telemetry, spans} = collector();
    const injector = new Injector();
    injector.set(TELEMETRY, telemetry);
    const interceptor = new TracedInterceptor();
    let ran = 0;

    const result = await interceptor.invoke(intercepted(injector, {
      name: "orders.find",
      kind: "client",
      attributes: (request: InterceptedRequest) => ({"order.id": request.route.params.id}),
      resultAttributes: (order: any) => ({"order.total": order.total})
    }, async () => {
      ran++;
      return {id: "ORD-1", total: 8900};
    }));

    expect(result).toEqual({id: "ORD-1", total: 8900});
    expect(ran).toBe(1);
    expect(spans).toHaveLength(1);
    expect(spans[0].name).toBe("orders.find");
    expect(spans[0].options.kind).toBe("client");
    expect(spans[0].attributes).toEqual({"order.id": "ORD-1", "order.total": 8900});
    expect(spans[0].status).toEqual({code: "ok"});
    expect(spans[0].ended).toBe(1);
  });

  it("should default the kind to internal and accept static attributes", async () => {
    const {telemetry, spans} = collector();
    const injector = new Injector();
    injector.set(TELEMETRY, telemetry);
    const interceptor = new TracedInterceptor();

    await interceptor.invoke(intercepted(injector, {
      name: "orders.place",
      attributes: {"order.source": "http"}
    }, () => "done"));

    expect(spans[0].options.kind).toBe("internal");
    expect(spans[0].options.attributes).toEqual({"order.source": "http"});
    expect(spans[0].attributes).toEqual({"order.source": "http"});
  });

  it("should record error attributes, the exception and an error status, then rethrow", async () => {
    const {telemetry, spans} = collector();
    const injector = new Injector();
    injector.set(TELEMETRY, telemetry);
    const interceptor = new TracedInterceptor();
    const error = new Error("boom");

    await expect(interceptor.invoke(intercepted(injector, {
      name: "orders.place",
      errorAttributes: (thrown: unknown) => ({"order.rejected": thrown === error ? "payment-refused" : "other"})
    }, async () => {
      throw error;
    }))).rejects.toBe(error);

    expect(spans[0].attributes).toEqual({"order.rejected": "payment-refused"});
    expect(spans[0].exception).toBe(error);
    expect(spans[0].status).toEqual({code: "error", message: "boom"});
    expect(spans[0].ended).toBe(1);
  });

  it("should report a non-Error rejection message as its string form", async () => {
    const {telemetry, spans} = collector();
    const injector = new Injector();
    injector.set(TELEMETRY, telemetry);
    const interceptor = new TracedInterceptor();

    await expect(interceptor.invoke(intercepted(injector, {name: "work"}, () => {
      throw "plain string";
    }))).rejects.toBe("plain string");

    expect(spans[0].status).toEqual({code: "error", message: "plain string"});
  });

  it("should run the handler with no span when no telemetry provider is published", async () => {
    const injector = new Injector();
    const interceptor = new TracedInterceptor();

    const value = await interceptor.invoke(intercepted(injector, {name: "noop"}, () => 42));

    expect(value).toBe(42);
  });

  it("should run the handler when the provider's startSpan throws", async () => {
    const injector = new Injector();
    injector.set(TELEMETRY, {
      startSpan(): any {
        throw new Error("tracer exploded");
      }
    });
    const interceptor = new TracedInterceptor();

    await expect(interceptor.invoke(intercepted(injector, {name: "broken"}, () => "still works")))
      .resolves.toBe("still works");
  });

  it("should still start the span when an attribute resolver throws", async () => {
    const {telemetry, spans} = collector();
    const injector = new Injector();
    injector.set(TELEMETRY, telemetry);
    const interceptor = new TracedInterceptor();

    const value = await interceptor.invoke(intercepted(injector, {
      name: "orders.find",
      attributes: () => {
        throw new Error("attributes failed");
      },
      resultAttributes: () => {
        throw new Error("resultAttributes failed");
      }
    }, () => "value"));

    expect(value).toBe("value");
    expect(spans).toHaveLength(1);
    expect(spans[0].attributes).toEqual({});
    expect(spans[0].status).toEqual({code: "ok"});
  });

  it("should never let a throwing span method change the result or the error", async () => {
    const brokenSpan = {
      setAttribute(): void {
        throw new Error("setAttribute failed");
      },
      recordException(): void {
        throw new Error("recordException failed");
      },
      setStatus(): void {
        throw new Error("setStatus failed");
      },
      end(): void {
        throw new Error("end failed");
      }
    };
    const injector = new Injector();
    injector.set(TELEMETRY, {startSpan: (): any => brokenSpan});
    const interceptor = new TracedInterceptor();

    await expect(interceptor.invoke(intercepted(injector, {
      name: "broken",
      resultAttributes: () => ({"order.ok": true})
    }, () => "value"))).resolves.toBe("value");

    const error = new Error("work failed");
    await expect(interceptor.invoke(intercepted(injector, {
      name: "broken",
      errorAttributes: () => ({"order.rejected": "payment-refused"})
    }, () => {
      throw error;
    }))).rejects.toBe(error);
  });

  it("should fall back to a generic span name when the args carry none", async () => {
    const {telemetry, spans} = collector();
    const injector = new Injector();
    injector.set(TELEMETRY, telemetry);
    const interceptor = new TracedInterceptor();

    await interceptor.invoke(intercepted(injector, undefined, () => "value"));

    expect(spans[0].name).toBe("route");
  });
});

describe("TracedRequest decorator", () => {

  it("should register the interceptor metadata with the name, kind and options", () => {
    class SampleController {
      find(): string {
        return "ok";
      }
    }
    const descriptor = Object.getOwnPropertyDescriptor(SampleController.prototype, "find");
    const attributes = (): Record<string, any> => ({"order.id": "ORD-1"});

    TracedRequest("orders.find", {kind: "client", attributes})(SampleController.prototype, "find", descriptor!);

    const record = getAllMetadataForTarget(SampleController.prototype as any)
      .find(item => item.decorator === TracedInterceptor);
    expect(record).toBeDefined();
    expect(record!.args.args).toEqual({name: "orders.find", kind: "client", attributes});
  });

  it("should refuse an empty span name", () => {
    expect(() => TracedRequest("")).toThrow("@TracedRequest: a span name is required");
  });

  it("should refuse a target that is not a method", () => {
    class SampleController {
      value = 1;
    }
    const descriptor = Object.getOwnPropertyDescriptor(SampleController.prototype, "value");

    expect(() => TracedRequest("orders.find")(SampleController.prototype, "value", descriptor!))
      .toThrow("is not a method");
  });

  it("should refuse a second @TracedRequest on the same method", () => {
    class SampleController {
      find(): string {
        return "ok";
      }
    }
    const descriptor = Object.getOwnPropertyDescriptor(SampleController.prototype, "find");

    TracedRequest("orders.find")(SampleController.prototype, "find", descriptor!);
    expect(() => TracedRequest("orders.find.again")(SampleController.prototype, "find", descriptor!))
      .toThrow("is declared more than once");
  });
});
