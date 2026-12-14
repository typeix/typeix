import {Inject} from "@typeix/di";
import {Controller, GET, RootModule} from "../decorators";
import {ROUTE_INFO, TELEMETRY} from "@typeix/router";
import {fakeHttpServer, FakeServerApi} from "../helpers";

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

const okCollector = collector();

/** The fake server resolves on `finish`; the global middleware closes the span just after that. */
function settle(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

@Controller({path: "/telemetry"})
class TelemetryController {
  @GET("/ok")
  ok(@Inject(ROUTE_INFO) info: any): any {
    return {info};
  }

  @GET("/fail")
  fail(): any {
    throw new Error("handler failed");
  }
}

@RootModule({
  shared_providers: [{provide: TELEMETRY, useValue: okCollector.telemetry}],
  controllers: [TelemetryController]
})
class TelemetryApp {
}

@Controller({path: "/broken"})
class BrokenController {
  @GET("/ok")
  ok(): any {
    return {ok: true};
  }
}

@RootModule({
  shared_providers: [{
    provide: TELEMETRY,
    useValue: {
      startSpan(): any {
        throw new Error("tracer exploded");
      }
    }
  }],
  controllers: [BrokenController]
})
class BrokenTelemetryApp {
}

describe("request telemetry", () => {

  let app: FakeServerApi;

  beforeAll(async () => {
    app = await fakeHttpServer(TelemetryApp);
  });

  beforeEach(() => {
    okCollector.spans.length = 0;
  });

  it("should start and end one span per request with route attributes", async () => {
    const response = await app.GET("/telemetry/ok");
    await settle();
    expect(response.getStatusCode()).toBe(200);
    expect(okCollector.spans).toHaveLength(1);
    const span = okCollector.spans[0];
    expect(span.name).toContain("/telemetry/ok");
    expect(span.options.kind).toBe("server");
    expect(span.attributes["http.request.method"]).toBe("GET");
    expect(span.attributes["url.path"]).toBe("/telemetry/ok");
    expect(span.attributes["http.route"]).toBe("/telemetry/ok");
    expect(span.attributes["typeix.controller"]).toBe("TelemetryController");
    expect(span.attributes["typeix.handler"]).toBe("ok");
    expect(span.attributes["http.response.status_code"]).toBe(200);
    expect(span.status).toEqual({code: "ok"});
    expect(span.ended).toBe(true);
  });

  it("should publish route info for the handler and the span", async () => {
    const response = await app.GET("/telemetry/ok");
    const body = JSON.parse(response.getBody().toString());
    expect(body.info.controller).toBe("TelemetryController");
    expect(body.info.handler).toBe("ok");
    expect(body.info.method).toBe("GET");
  });

  it("should record the exception and error status when the handler throws", async () => {
    await app.GET("/telemetry/fail");
    await settle();
    expect(okCollector.spans).toHaveLength(1);
    expect(okCollector.spans[0].exception).toBeInstanceOf(Error);
    expect(okCollector.spans[0].status.code).toBe("error");
    expect(okCollector.spans[0].ended).toBe(true);
  });

  it("should create the server span for an unmatched route", async () => {
    const response = await app.GET("/telemetry/missing");
    await settle();
    expect(response.getStatusCode()).toBe(404);
    expect(okCollector.spans).toHaveLength(1);
    const span = okCollector.spans[0];
    expect(span.name).toContain("/telemetry/missing");
    expect(span.attributes["http.request.method"]).toBe("GET");
    expect(span.attributes["url.path"]).toBe("/telemetry/missing");
    expect(span.attributes["http.response.status_code"]).toBe(404);
    expect(span.attributes["typeix.controller"]).toBeUndefined();
    expect(span.status).toEqual({code: "ok"});
    expect(span.ended).toBe(true);
  });

  it("should cover a preflight OPTIONS in the server span", async () => {
    const response = await app.OPTIONS("/telemetry/ok");
    await settle();
    expect(response.getStatusCode()).toBe(404);
    expect(okCollector.spans).toHaveLength(1);
    expect(okCollector.spans[0].attributes["http.request.method"]).toBe("OPTIONS");
    expect(okCollector.spans[0].ended).toBe(true);
  });

  it("should never let a broken telemetry provider break the request", async () => {
    const broken = await fakeHttpServer(BrokenTelemetryApp);
    const response = await broken.GET("/broken/ok");
    expect(response.getStatusCode()).toBe(200);
    expect(JSON.parse(response.getBody().toString())).toEqual({ok: true});
  });
});
