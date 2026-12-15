import {Inject, Injectable, Injector, verifyProvider} from "@typeix/di";
import {z} from "zod";
import {AiTool, AiToolset} from "../decorators/tools";
import {aiSdk} from "../helpers/sdk";
import {AiToolScope} from "../session/scope";
import {scanToolsets, scanTools} from "./scanner";
import {buildToolSet, filterTools, toolApprovalOf} from "./toolset";

@AiToolset({prefix: "note."})
class NoteTools {
  @AiTool({description: "List the notes", inputSchema: {type: "object"}})
  async list(input: any): Promise<any> {
    return {ok: true, input};
  }

  @AiTool({name: "secret", description: "Delete everything", needsApproval: true})
  async destroy(input: any): Promise<any> {
    return {deleted: true};
  }
}

class Plain {
  async nothing(): Promise<void> {
    return undefined;
  }
}

@AiToolset()
class Other {
  @AiTool({description: "Duplicate"})
  async dup(): Promise<any> {
    return {dup: true};
  }
}

@AiToolset()
class Duplicate {
  @AiTool({name: "secret"})
  async again(): Promise<any> {
    return {again: true};
  }
}

/**
 * A module injector backed by a map, so the scanner is exercised without booting an application.
 * @param classes the providers and controllers of the one module
 */
function moduleInjectorOf(classes: Array<any>): any {
  class FeatureModule {
  }

  return {
    getAllMetadata: (): Map<any, any> => new Map([[FeatureModule, {providers: classes, controllers: []}]])
  };
}

describe("tool scanning", () => {

  it("should find the tools of a toolset, with the prefix applied", () => {
    const toolsets = scanToolsets(moduleInjectorOf([NoteTools, Plain]));
    expect(toolsets).toHaveLength(1);
    expect(toolsets[0].prefix).toBe("note.");
    expect(toolsets[0].tools.map(item => item.name)).toEqual(["note.list", "secret"]);
    expect(toolsets[0].tools[0].description).toBe("List the notes");
    expect(toolsets[0].tools[1].needsApproval).toBe(true);
  });

  it("should skip a class without tools", () => {
    expect(scanToolsets(moduleInjectorOf([Plain]))).toEqual([]);
    expect(scanTools(moduleInjectorOf([Plain]))).toEqual([]);
  });

  it("should flatten the tool list", () => {
    expect(scanTools(moduleInjectorOf([NoteTools])).map(item => item.name)).toEqual(["note.list", "secret"]);
  });

  it("should refuse two tools with the same name", () => {
    expect(() => scanTools(moduleInjectorOf([NoteTools, Duplicate]))).toThrow(/tool names must be unique/);
  });

  it("should remember which module declares a tool", () => {
    const [tool] = scanTools(moduleInjectorOf([NoteTools]));
    expect(tool.module).toBeDefined();
    expect(tool.toolClass).toBe(NoteTools);
    expect(tool.provider.provide).toBe(NoteTools);
  });
});

describe("tool set building", () => {

  const definitions = scanTools(moduleInjectorOf([NoteTools]));

  /** a scope that hands out a fresh instance, and an sdk whose `tool` returns the definition */
  function harness(): {tools: Record<string, any>; calls: Array<any>} {
    const calls: Array<any> = [];
    const scope = {
      instanceOf: async (definition: any): Promise<any> => {
        calls.push(definition.name);
        return {instance: new NoteTools(), injector: undefined};
      }
    };
    const sdk = {tool: (options: any): any => options};
    return {tools: buildToolSet(sdk, {definitions, scope: scope as any}) as any, calls};
  }

  it("should build one sdk tool per definition", () => {
    const {tools} = harness();
    expect(Object.keys(tools)).toEqual(["note.list", "secret"]);
    expect(tools["note.list"].description).toBe("List the notes");
  });

  it("should resolve the instance from the scope and call the method", async () => {
    const {tools, calls} = harness();
    const result = await tools["note.list"].execute({id: 1}, {toolCallId: "call-1"});
    expect(result).toEqual({ok: true, input: {id: 1}});
    expect(calls).toEqual(["note.list"]);
  });

  it("should limit the set to the names a route declared", () => {
    const {tools} = harness();
    const limited = buildToolSet({tool: (options: any): any => options} as any, {
      definitions,
      scope: {instanceOf: async (): Promise<any> => ({instance: new NoteTools()})} as any,
      only: ["secret"]
    });
    expect(Object.keys(limited!)).toEqual(["secret"]);
  });

  it("should answer undefined when a route has no tool to call", () => {
    expect(buildToolSet({tool: (options: any): any => options} as any, {
      definitions,
      scope: {} as any,
      only: ["nothing"]
    })).toBeUndefined();
    expect(buildToolSet({tool: (options: any): any => options} as any, {definitions: [], scope: {} as any}))
      .toBeUndefined();
  });
});

describe("configured tools", () => {

  it("should keep every configured tool when a route narrows nothing", () => {
    expect(filterTools({found: 1, handWritten: 2})).toEqual({found: 1, handWritten: 2});
  });

  it("should keep only the names a route declared", () => {
    expect(filterTools({found: 1, handWritten: 2}, ["handWritten"])).toEqual({handWritten: 2});
  });

  it("should answer an empty set when nothing is configured", () => {
    expect(filterTools(undefined)).toEqual({});
    expect(filterTools({found: 1}, ["nothing"])).toEqual({});
  });
});

describe("tool approval", () => {

  const definitions = scanTools(moduleInjectorOf([NoteTools]));

  it("should map a tool that needs approval", () => {
    expect(toolApprovalOf(definitions)).toEqual({secret: "user-approval"});
  });

  it("should ignore a tool the route did not enable", () => {
    expect(toolApprovalOf(definitions, ["note.list"])).toEqual({});
  });

  it("should answer an empty map when nothing needs approval", () => {
    expect(toolApprovalOf([])).toEqual({});
  });
});

@Injectable()
class Notes {
  list(): Array<string> {
    return ["first"];
  }
}

@AiToolset({prefix: "real."})
class RealTools {
  static seen: Array<any> = [];

  @Inject() private notes: Notes;

  @AiTool({description: "Double a value", inputSchema: z.object({value: z.number()})})
  async run(input: {value: number}, execution: any): Promise<any> {
    RealTools.seen.push({input, toolCallId: execution?.toolCallId});
    return {doubled: input.value * 2, notes: this.notes.list()};
  }
}

class FakeRequest {
}

class FakeResponse {
}

/**
 * The execution chain, against the real `tool()`.
 *
 * `MockLanguageModelV4` does not drive tool execution - a probe against the SDK alone shows
 * `execute` never called for a registered tool - so the one link the end to end spec cannot cover
 * is covered here, where the only unknown is this package's own code: the scanned definition, the
 * schema the SDK accepts, the scope, and the injected instance behind it.
 */
describe("tool set against the real sdk", () => {

  let parent: Injector;

  beforeAll(async () => {
    parent = new Injector();
    await parent.createAndResolve(verifyProvider(Notes), []);
  });

  afterAll(() => {
    parent.destroy();
  });

  beforeEach(() => {
    RealTools.seen.length = 0;
  });

  it("should build a tool the sdk accepts, and run it on an injected instance", async () => {
    const scope = new AiToolScope({getInjector: (): Injector => parent}, new FakeRequest(), new FakeResponse());
    const tools = buildToolSet(aiSdk(), {definitions: scanTools(moduleInjectorOf([RealTools])), scope});
    expect(Object.keys(tools!)).toEqual(["real.run"]);
    expect(typeof tools!["real.run"].execute).toBe("function");
    expect(await tools!["real.run"].execute({value: 7}, {toolCallId: "call-9"}))
      .toEqual({doubled: 14, notes: ["first"]});
    /** the method receives the validated input and the SDK execution options */
    expect(RealTools.seen).toEqual([{input: {value: 7}, toolCallId: "call-9"}]);
    scope.destroy();
  });

  it("should hand the same instance to every call of a request", async () => {
    const scope = new AiToolScope({getInjector: (): Injector => parent}, new FakeRequest(), new FakeResponse());
    const definitions = scanTools(moduleInjectorOf([RealTools]));
    const tools = buildToolSet(aiSdk(), {definitions, scope});
    await tools!["real.run"].execute({value: 1}, {toolCallId: "a"});
    await tools!["real.run"].execute({value: 2}, {toolCallId: "b"});
    expect(RealTools.seen.map(item => item.toolCallId)).toEqual(["a", "b"]);
    expect(scope.has(definitions[0].module)).toBe(true);
    scope.destroy();
  });
});
