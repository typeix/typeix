import {AiTool, AiToolset} from "../decorators/tools";
import {scanTools} from "./scanner";
import {buildToolSet} from "./toolset";

@AiToolset({prefix: "trace."})
class TracedTools {
  @AiTool({description: "Echo the input", inputSchema: {type: "object"}})
  async echo(input: any): Promise<any> {
    if (input?.fail === true) {
      throw new Error("tool failed");
    }
    return {echo: input};
  }
}

function moduleInjectorOf(classes: Array<any>): any {
  class FeatureModule {
  }
  return {
    getAllMetadata: (): Map<any, any> => new Map([[FeatureModule, {providers: classes, controllers: []}]])
  };
}

function collector(): {spans: Array<any>; telemetry: any} {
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

describe("tool telemetry", () => {

  const definitions = scanTools(moduleInjectorOf([TracedTools]));
  const sdk = {tool: (options: any): any => options};

  it("should create a tool span with the tool name and mark it ok", async () => {
    const fake = collector();
    const tools = buildToolSet(sdk, {
      definitions,
      scope: {
        instanceOf: async (): Promise<any> => ({instance: new TracedTools(), injector: undefined}),
        telemetry: () => fake.telemetry
      } as any
    }) as any;

    const result = await tools["trace.echo"].execute({value: 1}, {toolCallId: "c1"});

    expect(result).toEqual({echo: {value: 1}});
    expect(fake.spans).toHaveLength(1);
    expect(fake.spans[0].name).toBe("tool trace.echo");
    expect(fake.spans[0].options.kind).toBe("internal");
    expect(fake.spans[0].attributes).toEqual({
      "gen_ai.tool.name": "trace.echo",
      "typeix.tool": "trace.echo"
    });
    expect(fake.spans[0].status).toEqual({code: "ok"});
    expect(fake.spans[0].ended).toBe(true);
  });

  it("should record the exception and error status when the tool throws", async () => {
    const fake = collector();
    const tools = buildToolSet(sdk, {
      definitions,
      scope: {
        instanceOf: async (): Promise<any> => ({instance: new TracedTools(), injector: undefined}),
        telemetry: () => fake.telemetry
      } as any
    }) as any;

    await expect(tools["trace.echo"].execute({fail: true}, {toolCallId: "c2"}))
      .rejects.toThrow("tool failed");
    expect(fake.spans[0].exception).toBeInstanceOf(Error);
    expect(fake.spans[0].status).toEqual({code: "error", message: "tool failed"});
    expect(fake.spans[0].ended).toBe(true);
  });

  it("should run the tool with no span when telemetry is absent or throws", async () => {
    const withoutProvider = buildToolSet(sdk, {
      definitions,
      scope: {
        instanceOf: async (): Promise<any> => ({instance: new TracedTools(), injector: undefined}),
        telemetry: () => undefined
      } as any
    }) as any;
    await expect(withoutProvider["trace.echo"].execute({value: 2}, {toolCallId: "c3"}))
      .resolves.toEqual({echo: {value: 2}});

    const throwing = buildToolSet(sdk, {
      definitions,
      scope: {
        instanceOf: async (): Promise<any> => ({instance: new TracedTools(), injector: undefined}),
        telemetry: () => ({
          startSpan: (): any => {
            throw new Error("tracer down");
          }
        })
      } as any
    }) as any;
    await expect(throwing["trace.echo"].execute({value: 3}, {toolCallId: "c4"}))
      .resolves.toEqual({echo: {value: 3}});
  });
});
