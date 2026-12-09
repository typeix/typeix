import {AiTool, AiToolset} from "../decorators/tools";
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
    expect(Object.keys(limited)).toEqual(["secret"]);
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
