import {
  currentTelemetry,
  currentTelemetryContext,
  runInTelemetrySpan,
  TelemetrySpan
} from "./telemetry";

interface FakeOptions {
  failStart?: boolean;
  failSpan?: boolean;
  noContext?: boolean;
  noSpan?: boolean;
}

function fakeTelemetry(options: FakeOptions = {}): {telemetry: any; spans: Array<any>} {
  let counter = 0;
  const spans: Array<any> = [];
  const telemetry = {
    startSpan(name: string, spanOptions: any): TelemetrySpan | undefined {
      if (options.failStart) {
        throw new Error("start failed");
      }
      if (options.noSpan) {
        return undefined;
      }
      const span: any = {
        id: `span-${++counter}`,
        name,
        options: spanOptions,
        attributes: {...(spanOptions?.attributes ?? {})},
        status: undefined,
        exception: undefined,
        ended: false,
        setAttribute(key: string, value: any): void {
          if (options.failSpan) {
            throw new Error("setAttribute failed");
          }
          span.attributes[key] = value;
        },
        recordException(error: unknown): void {
          if (options.failSpan) {
            throw new Error("recordException failed");
          }
          span.exception = error;
        },
        setStatus(status: any): void {
          if (options.failSpan) {
            throw new Error("setStatus failed");
          }
          span.status = status;
        },
        end(): void {
          span.ended = true;
          if (options.failSpan) {
            throw new Error("end failed");
          }
        }
      };
      if (!options.noContext) {
        span.context = (): any => ({value: {spanId: span.id}});
      }
      spans.push(span);
      return span;
    }
  };
  return {telemetry, spans};
}

describe("runInTelemetrySpan", () => {

  it("should start, context, end and return the callback result", async () => {
    const {telemetry, spans} = fakeTelemetry();
    let callbackSpan: any;
    const result = await runInTelemetrySpan(
      telemetry,
      "orders.find",
      {kind: "server", attributes: {"http.route": "/orders"}},
      span => {
        callbackSpan = span;
        expect(currentTelemetry()).toBe(telemetry);
        expect(currentTelemetryContext()).toEqual({value: {spanId: "span-1"}});
        return "value";
      }
    );
    expect(result).toBe("value");
    expect(callbackSpan).toBe(spans[0]);
    expect(spans[0].options.kind).toBe("server");
    expect(spans[0].attributes).toEqual({"http.route": "/orders"});
    expect(spans[0].status).toBeUndefined();
    expect(spans[0].ended).toBe(true);
    expect(currentTelemetry()).toBeUndefined();
    expect(currentTelemetryContext()).toBeUndefined();
  });

  it("should pass the active context as parent to nested spans", async () => {
    const {telemetry, spans} = fakeTelemetry();
    let innerContext: any;
    await runInTelemetrySpan(telemetry, "outer", {}, async () => {
      expect(currentTelemetryContext()).toEqual({value: {spanId: "span-1"}});
      await runInTelemetrySpan(telemetry, "inner", {kind: "internal"}, () => {
        innerContext = currentTelemetryContext();
      });
      expect(currentTelemetryContext()).toEqual({value: {spanId: "span-1"}});
    });
    expect(spans).toHaveLength(2);
    expect(spans[1].options.parent).toEqual({value: {spanId: "span-1"}});
    expect(innerContext).toEqual({value: {spanId: "span-2"}});
    expect(spans[0].ended).toBe(true);
    expect(spans[1].ended).toBe(true);
  });

  it("should use an explicit parent over the active one", async () => {
    const {telemetry, spans} = fakeTelemetry();
    const explicit = {value: {spanId: "explicit"}};
    await runInTelemetrySpan(telemetry, "outer", {}, async () => {
      await runInTelemetrySpan(telemetry, "inner", {parent: explicit}, async () => undefined);
    });
    expect(spans[1].options.parent).toBe(explicit);
  });

  it("should fall back to the span itself when the provider has no context()", async () => {
    const {telemetry, spans} = fakeTelemetry({noContext: true});
    let context: any;
    await runInTelemetrySpan(telemetry, "outer", {}, async span => {
      context = currentTelemetryContext();
      await runInTelemetrySpan(telemetry, "inner", {}, async () => undefined);
      expect(span).toBe(spans[0]);
    });
    expect(context).toEqual({value: spans[0]});
    expect(spans[1].options.parent).toEqual({value: spans[0]});
  });

  it("should record an exception, set an error status, end and rethrow", async () => {
    const {telemetry, spans} = fakeTelemetry();
    const error = new Error("boom");
    await expect(runInTelemetrySpan(telemetry, "work", {}, async () => {
      throw error;
    })).rejects.toBe(error);
    expect(spans[0].exception).toBe(error);
    expect(spans[0].status).toEqual({code: "error", message: "boom"});
    expect(spans[0].ended).toBe(true);
  });

  it("should stringify a non-Error rejection", async () => {
    const {telemetry, spans} = fakeTelemetry();
    await expect(runInTelemetrySpan(telemetry, "work", {}, () => {
      throw "plain";
    })).rejects.toBe("plain");
    expect(spans[0].status).toEqual({code: "error", message: "plain"});
  });

  it("should run the callback when startSpan throws", async () => {
    const {telemetry} = fakeTelemetry({failStart: true});
    let ran = false;
    const result = await runInTelemetrySpan(telemetry, "work", {}, () => {
      ran = true;
      expect(currentTelemetry()).toBe(telemetry);
      expect(currentTelemetryContext()).toBeUndefined();
      return 42;
    });
    expect(ran).toBe(true);
    expect(result).toBe(42);
  });

  it("should pass through when startSpan returns undefined", async () => {
    const {telemetry} = fakeTelemetry({noSpan: true});
    const result = await runInTelemetrySpan(telemetry, "work", {}, span => {
      expect(span).toBeUndefined();
      return "ok";
    });
    expect(result).toBe("ok");
  });

  it("should swallow throwing span methods and keep the outcome", async () => {
    const {telemetry, spans} = fakeTelemetry({failSpan: true});
    const value = await runInTelemetrySpan(telemetry, "work", {}, async () => "result");
    expect(value).toBe("result");
    expect(spans[0].ended).toBe(true);

    const error = new Error("callback failed");
    await expect(runInTelemetrySpan(telemetry, "work", {}, async () => {
      throw error;
    })).rejects.toBe(error);
  });

  it("should run without telemetry and without touching the context", async () => {
    const value = await runInTelemetrySpan(undefined, "work", {}, () => {
      expect(currentTelemetry()).toBeUndefined();
      expect(currentTelemetryContext()).toBeUndefined();
      return "done";
    });
    expect(value).toBe("done");
  });

  it("should keep the outer parent when telemetry is missing in a nested call", async () => {
    const {telemetry, spans} = fakeTelemetry();
    await runInTelemetrySpan(telemetry, "outer", {}, async () => {
      await runInTelemetrySpan(undefined, "no-provider", {}, async () => {
        expect(currentTelemetry()).toBeUndefined();
        expect(currentTelemetryContext()).toEqual({value: {spanId: "span-1"}});
        await runInTelemetrySpan(telemetry, "inner", {}, async () => undefined);
      });
    });
    expect(spans).toHaveLength(2);
    expect(spans[1].options.parent).toEqual({value: {spanId: "span-1"}});
  });
});
