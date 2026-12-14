import {Injectable} from "@typeix/di";
import {Module, ModuleInjector} from "@typeix/modules";
import {TELEMETRY} from "@typeix/resty";
import {TracedMethod} from "./method-traced";

function collector(): {spans: Array<any>; telemetry: any} {
  const spans: Array<any> = [];
  let counter = 0;
  return {
    spans,
    telemetry: {
      startSpan(name: string, options: any): any {
        const id = ++counter;
        const span: any = {
          id,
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

describe("TracedMethod decorator", () => {

  it("should wrap a service method in a span with attributes and result attributes", async () => {
    const fake = collector();

    @Injectable()
    class OrdersService {
      @TracedMethod("orders.find", {
        kind: "client",
        attributes: method => ({"order.id": method.methodArgs[0]}),
        resultAttributes: result => ({"order.status": result.status})
      })
      async find(id: string): Promise<{id: string; status: string}> {
        return {id, status: "open"};
      }
    }

    @Module({
      providers: [OrdersService],
      shared_providers: [{provide: TELEMETRY, useValue: fake.telemetry}]
    })
    class Application {
    }

    const injector = await ModuleInjector.createAndResolve(Application, []);
    const service = injector.getInjector(Application).get(OrdersService);

    const result = await service.find("ORD-1");

    expect(result).toEqual({id: "ORD-1", status: "open"});
    expect(fake.spans).toHaveLength(1);
    expect(fake.spans[0].name).toBe("orders.find");
    expect(fake.spans[0].options.kind).toBe("client");
    expect(fake.spans[0].attributes).toEqual({"order.id": "ORD-1", "order.status": "open"});
    expect(fake.spans[0].status).toEqual({code: "ok"});
    expect(fake.spans[0].ended).toBe(true);
  });

  it("should record error attributes and the exception, then rethrow", async () => {
    const fake = collector();

    @Injectable()
    class FailingService {
      @TracedMethod("orders.remove", {
        errorAttributes: (error: unknown) => ({
          "error.kind": error instanceof Error ? error.name : "unknown"
        })
      })
      async remove(): Promise<void> {
        throw new Error("remove failed");
      }
    }

    @Module({
      providers: [FailingService],
      shared_providers: [{provide: TELEMETRY, useValue: fake.telemetry}]
    })
    class Application {
    }

    const injector = await ModuleInjector.createAndResolve(Application, []);
    const service = injector.getInjector(Application).get(FailingService);

    await expect(service.remove()).rejects.toThrow("remove failed");
    expect(fake.spans[0].attributes).toEqual({"error.kind": "Error"});
    expect(fake.spans[0].exception).toBeInstanceOf(Error);
    expect(fake.spans[0].status).toEqual({code: "error", message: "remove failed"});
    expect(fake.spans[0].ended).toBe(true);
  });

  it("should run the method with no span when telemetry is missing", async () => {
    const fakeWithoutProvider = collector();
    void fakeWithoutProvider;

    @Injectable()
    class PlainService {
      @TracedMethod("plain.work")
      async work(): Promise<string> {
        return "done";
      }
    }

    @Module({providers: [PlainService], shared_providers: []})
    class Application {
    }

    const injector = await ModuleInjector.createAndResolve(Application, []);
    const service = injector.getInjector(Application).get(PlainService);
    expect(await service.work()).toBe("done");
  });

  it("should refuse an empty name and non-Promise targets", () => {
    expect(() => TracedMethod("")).toThrow("@TracedMethod: a span name is required");

    class BadTargets {
      value = 1;

      syncWork(): string {
        return "no";
      }
    }

    expect(BadTargets).toBeDefined();
    const getterDescriptor = Object.getOwnPropertyDescriptor(BadTargets.prototype, "value");
    expect(() => TracedMethod("orders.find")(BadTargets.prototype, "value", getterDescriptor as any))
      .toThrow(/is not a method/);

    class SyncTarget {
      run(): string {
        return "x";
      }
    }
    const syncDescriptor = Object.getOwnPropertyDescriptor(SyncTarget.prototype, "run");
    expect(() => TracedMethod("sync.work")(SyncTarget.prototype, "run", syncDescriptor as any))
      .toThrow(/needs a Promise-returning method/);
  });

  it("should also work on a controller method resolved through the injector", async () => {
    const fake = collector();

    @Injectable()
    class ControllerLike {
      @TracedMethod("controller.handle", {attributes: {"controller.kind": "test"}})
      async handle(input: string): Promise<string> {
        return `ok:${input}`;
      }
    }

    @Module({
      providers: [ControllerLike],
      shared_providers: [{provide: TELEMETRY, useValue: fake.telemetry}]
    })
    class Application {
    }

    const injector = await ModuleInjector.createAndResolve(Application, []);
    const controller = injector.getInjector(Application).get(ControllerLike);
    expect(await controller.handle("a")).toBe("ok:a");
    expect(fake.spans[0].name).toBe("controller.handle");
    expect(fake.spans[0].attributes).toEqual({"controller.kind": "test"});
    expect(fake.spans[0].status).toEqual({code: "ok"});
  });
});
