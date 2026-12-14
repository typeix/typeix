import {runInTelemetrySpan, TELEMETRY} from "@typeix/resty";
import {collectBootstrapContributors, Module} from "@typeix/modules";
import {
  createObserveTelemetry,
  ObserveConfiguration,
  OpenTelemetryProvider,
  resolveObserveApi,
  resolveTracer
} from "./telemetry";

function fakeTracer(): {tracer: any; spans: Array<any>} {
  const spans: Array<any> = [];
  const tracer = {
    startSpan(name: string, options: any, parent?: any): any {
      const span = {
        name,
        options,
        parent,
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
  };
  return {tracer, spans};
}

describe("resty-observe", () => {

  it("should map the telemetry span contract onto a tracer", () => {
    const {tracer, spans} = fakeTracer();
    const provider = new OpenTelemetryProvider(tracer);
    const span = provider.startSpan("GET /orders", {
      kind: "server",
      attributes: {a: 1, b: undefined}
    });
    span.setAttribute("c", "x");
    span.setAttribute("d", undefined);
    span.setStatus({code: "ok"});
    span.end();
    span.end();
    expect(spans).toHaveLength(1);
    expect(spans[0].name).toBe("GET /orders");
    expect(spans[0].options.kind).toBe(1);
    expect(spans[0].options.attributes).toEqual({a: 1});
    expect(spans[0].attributes).toEqual({a: 1, c: "x"});
    expect(spans[0].status).toEqual({code: 1, message: undefined});
    expect(spans[0].ended).toBe(1);
  });

  it("should expose a span context and pass an explicit or active parent to the tracer", async () => {
    const {tracer, spans} = fakeTracer();
    const api = {
      context: {active: (): any => ({active: true})},
      trace: {setSpan: (context: any, span: any): any => ({context, span})}
    };
    const provider = new OpenTelemetryProvider(tracer, api);
    const parent = {value: {parent: true}};
    const span = provider.startSpan("child", {parent});
    expect(spans[0].parent).toEqual({parent: true});
    expect(span.context!()).toEqual({value: {context: {active: true}, span: spans[0]}});

    await runInTelemetrySpan(provider, "outer", {}, async () => {
      await runInTelemetrySpan(provider, "inner", {}, async () => undefined);
    });
    expect(spans).toHaveLength(3);
    expect(spans[2].parent).toEqual({context: {active: true}, span: spans[1]});
  });

  it("should fall back to the tracer span when no OpenTelemetry api is present", () => {
    const {tracer, spans} = fakeTracer();
    const provider = new OpenTelemetryProvider(tracer);
    const span = provider.startSpan("work");
    expect(span.context!()).toEqual({value: spans[0]});
  });

  it("should resolve the explicit api or return undefined when the package is absent", () => {
    const explicit = {trace: {}};
    expect(resolveObserveApi({api: explicit})).toBe(explicit);
    expect(resolveObserveApi()).toBeUndefined();
  });

  it("should map client and internal span kinds and record exceptions", () => {
    const {tracer, spans} = fakeTracer();
    const provider = new OpenTelemetryProvider(tracer);
    const client = provider.startSpan("call", {kind: "client"});
    client.recordException(new Error("boom"));
    client.setStatus({code: "error", message: "failed"});
    client.end();
    const internal = provider.startSpan("work");
    internal.end();
    expect(spans[0].options.kind).toBe(2);
    expect(spans[0].exception).toBeInstanceOf(Error);
    expect(spans[0].status).toEqual({code: 2, message: "failed"});
    expect(spans[1].options.kind).toBe(0);
  });

  it("should resolve a tracer from explicit tracer, provider or api", () => {
    const explicit = fakeTracer().tracer;
    expect(resolveTracer({tracer: explicit})).toBe(explicit);
    const provider = fakeTracer().tracer;
    const fromProvider = resolveTracer({
      serviceName: "svc",
      tracerProvider: {getTracer: (name: string, version?: string): any => ({provider: name, version})}
    });
    expect(fromProvider).toEqual({provider: "svc", version: undefined});
    const fromApi = resolveTracer({
      tracerName: "custom",
      api: {trace: {getTracer: (name: string): any => ({api: name})}}
    });
    expect(fromApi).toEqual({api: "custom"});
    expect(resolveTracer({tracerName: "none", api: {}})).toBeUndefined();
    expect(resolveTracer({tracer: provider})).toBe(provider);
  });

  it("should create telemetry only when a tracer resolves", () => {
    const {tracer} = fakeTracer();
    expect(createObserveTelemetry({tracer})).toBeInstanceOf(OpenTelemetryProvider);
    expect(createObserveTelemetry({api: {}, tracerName: "missing"})).toBeUndefined();
  });

  it("should publish the provider through an after-graph bootstrap contributor", () => {
    const {tracer} = fakeTracer();

    @ObserveConfiguration({serviceName: "orders", tracer})
    @Module({providers: []})
    class Application {
    }

    const contributors = collectBootstrapContributors(Application, "after-graph");
    expect(contributors).toHaveLength(1);
    const contribution: any = contributors[0]({phase: "after-graph", shared: {}, isSync: false});
    expect(contribution.providers).toHaveLength(1);
    expect(contribution.providers[0].provide).toBe(TELEMETRY);
    expect(contribution.providers[0].useValue).toBeInstanceOf(OpenTelemetryProvider);
  });

  it("should publish nothing when no tracer can be resolved", () => {
    @ObserveConfiguration({api: {}, tracerName: "missing"})
    @Module({providers: []})
    class Application {
    }
    const contributors = collectBootstrapContributors(Application, "after-graph");
    expect(contributors[0]({phase: "after-graph", shared: {}, isSync: false})).toEqual({});
  });

  it("should refuse an invalid configuration", () => {
    expect(() => ObserveConfiguration(null as any)).toThrow(/configuration must be an object/);
  });
});
