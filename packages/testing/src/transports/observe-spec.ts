import {Inject, Injectable} from "@typeix/di";
import {Controller, GET, PathParam, RootModule} from "@typeix/resty";
import {ObserveConfiguration, TracedMethod, TracedRequest} from "@typeix/resty-observe";
import type {InterceptedRequest} from "@typeix/resty";
import {bootServer, send} from "../helpers/http";
import {barrier} from "../helpers/synchronization";

interface RecordedSpan {
  name: string;
  options: any;
  parent: any;
  attributes: Record<string, any>;
  status: any;
  exception: any;
  ended: number;
}

function createFakeTracer(): {tracer: any; spans: Array<RecordedSpan>} {
  const spans: Array<RecordedSpan> = [];
  const tracer = {
    startSpan(name: string, options: any, parent?: any): any {
      const span: RecordedSpan & Record<string, any> = {
        name,
        options,
        parent,
        attributes: {...(options?.attributes ?? {})},
        status: undefined,
        exception: undefined,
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
          span.ended += 1;
        }
      };
      spans.push(span);
      return span;
    }
  };
  return {tracer, spans};
}

const observed: {tracer?: any; spans: Array<RecordedSpan>} = {spans: []};

@Injectable()
class OrdersService {
  @TracedMethod("orders.service", {
    attributes: method => ({"order.service.id": method.methodArgs[0]})
  })
  async load(id: string): Promise<{id: string; total: number}> {
    return {id, total: id.length};
  }
}

@Controller({path: "/observe/orders", providers: [OrdersService]})
class ObserveOrdersController {
  @Inject() service: OrdersService;

  @GET("<id>")
  @TracedRequest("orders.find", {
    attributes: (request: InterceptedRequest) => ({"order.id": request.route.params.id})
  })
  async find(@PathParam("id") id: string): Promise<object> {
    const order = await this.service.load(id);
    return {id: order.id, total: order.total};
  }
}

@RootModule({shared_providers: [], controllers: [ObserveOrdersController]})
class NoTelemetryApplication {
}

describe("observe telemetry transport", () => {

  beforeEach(() => {
    const fake = createFakeTracer();
    observed.tracer = fake.tracer;
    observed.spans = fake.spans;
  });

  it("should record server, traced request and traced method spans for a real request", async () => {
    @ObserveConfiguration({tracer: observed.tracer})
    @RootModule({shared_providers: [], controllers: [ObserveOrdersController]})
    class ObservedApp {
    }
    const booted = await bootServer(ObservedApp);
    try {
      const response = await send(booted.port, {path: "/observe/orders/abc"});
      expect(response.status).toBe(200);
      expect(response.json.id).toBe("abc");
      const names = observed.spans.map(span => span.name);
      expect(names).toContain("HTTP GET /observe/orders/abc");
      expect(names).toContain("orders.find");
      expect(names).toContain("orders.service");
      const findSpan = observed.spans.find(span => span.name === "orders.find")!;
      expect(findSpan.attributes["order.id"]).toBe("abc");
      expect(findSpan.status).toEqual({code: 1, message: undefined});
      expect(findSpan.ended).toBe(1);
      const serviceSpan = observed.spans.find(span => span.name === "orders.service")!;
      expect(serviceSpan.attributes["order.service.id"]).toBe("abc");
      const serverSpan = observed.spans.find(span => span.name.startsWith("HTTP GET"))!;
      expect(serverSpan.attributes["typeix.controller"]).toBe("ObserveOrdersController");
      expect(serverSpan.ended).toBe(1);
    } finally {
      await booted.close();
    }
  });

  it("should isolate telemetry spans for 20 concurrent requests", async () => {
    @ObserveConfiguration({tracer: observed.tracer})
    @RootModule({shared_providers: [], controllers: [ObserveOrdersController]})
    class ObservedApp {
    }
    const booted = await bootServer(ObservedApp);
    const ids = Array.from({length: 20}, (_, index) => `order-${index}`);
    const gate = barrier(ids.length);
    try {
      const responses = await Promise.all(ids.map(async id => {
        await gate.wait();
        return {id, response: await send(booted.port, {path: `/observe/orders/${id}`})};
      }));
      for (const {id, response} of responses) {
        expect(response.status).toBe(200);
        expect(response.json.id).toBe(id);
      }
      const serverSpans = observed.spans.filter(span => span.name.startsWith("HTTP GET"));
      expect(serverSpans.length).toBe(ids.length);
      const findSpans = observed.spans.filter(span => span.name === "orders.find");
      expect(findSpans.length).toBe(ids.length);
      expect(new Set(findSpans.map(span => span.attributes["order.id"]))).toEqual(new Set(ids));
      const serviceSpans = observed.spans.filter(span => span.name === "orders.service");
      expect(serviceSpans.length).toBe(ids.length);
      expect(new Set(serviceSpans.map(span => span.attributes["order.service.id"]))).toEqual(new Set(ids));
      for (const span of observed.spans) {
        expect(span.ended).toBe(1);
      }
    } finally {
      await booted.close();
    }
  });

  it("should serve requests normally when no telemetry provider is published", async () => {
    const booted = await bootServer(NoTelemetryApplication);
    try {
      const response = await send(booted.port, {path: "/observe/orders/no-span"});
      expect(response.status).toBe(200);
      expect(response.json.id).toBe("no-span");
    } finally {
      await booted.close();
    }
  });
});
