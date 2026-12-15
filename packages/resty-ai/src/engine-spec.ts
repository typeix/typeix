import {Inject, Injectable, Injector, verifyProvider} from "@typeix/di";
import {z} from "zod";
import {AiTool, AiToolset} from "./decorators/tools";
import {AiEngine} from "./engine";
import {buildModelRegistry} from "./models/registry";
import {AiToolScope} from "./session/scope";
import {AiUsageTracker} from "./session/usage";
import {scanTools} from "./tools/scanner";

/**
 * The SDK test doubles live behind the `ai/test` subpath, which the CommonJS resolution this
 * package compiles with does not see - hence the require.
 */
const {MockLanguageModelV4, MockProviderV4} = require("ai/test");

const USAGE = {
  inputTokens: {total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 2, text: 2, reasoning: 0}
};

function textStream(text: string): ReadableStream {
  return new ReadableStream({
    start(controller): void {
      controller.enqueue({type: "stream-start", warnings: []});
      controller.enqueue({type: "text-start", id: "0"});
      controller.enqueue({type: "text-delta", id: "0", delta: text});
      controller.enqueue({type: "text-end", id: "0"});
      controller.enqueue({type: "finish", finishReason: "stop", usage: USAGE});
      controller.close();
    }
  });
}

function fakeProvider(): any {
  const model = new MockLanguageModelV4({
    provider: "fake",
    modelId: "m1",
    doStream: async (): Promise<any> => ({stream: textStream("hi there")}),
    doGenerate: async (): Promise<any> => ({
      content: [{type: "text", text: "hi there"}],
      finishReason: "stop",
      usage: USAGE
    })
  });
  return new MockProviderV4({languageModels: {m1: model}});
}

@Injectable()
class Notes {
  list(): Array<string> {
    return ["first"];
  }
}

@AiToolset()
class NoteTools {
  @Inject() private notes: Notes;

  @AiTool({description: "List", inputSchema: z.object({q: z.string().optional()})})
  async list(input: any): Promise<any> {
    return this.notes.list();
  }
}

class FeatureModule {
}

/**
 * Two fakes of different classes: the scope publishes them under their constructor, and one class
 * for both would collide in the injector.
 */
class FakeRequest {
}

class FakeResponse {
}

describe("AiEngine", () => {

  let engine: AiEngine;
  let usage: AiUsageTracker;
  let parent: Injector;

  beforeAll(async () => {
    const registry = await buildModelRegistry({
      providers: [{name: "fake", type: "factory", factory: fakeProvider}],
      separator: ">",
      default: "fake>m1",
      limits: {maxSteps: 2, maxOutputTokens: 64}
    });
    parent = new Injector();
    await parent.createAndResolve(verifyProvider(Notes), []);
    usage = new AiUsageTracker();
    engine = new AiEngine(registry, scanTools({
      getAllMetadata: (): Map<any, any> => new Map([[FeatureModule, {providers: [NoteTools], controllers: []}]])
    }), usage, {separator: ">", limits: {maxSteps: 2, maxOutputTokens: 64}});
  });

  afterAll(() => {
    parent.destroy();
  });

  it("should stream a call and record what it cost", async () => {
    const result = await engine.stream({prompt: "hello", model: "fake>m1", route: "POST /ai/chat"});
    expect(await result.text).toBe("hi there");
    expect(usage.totals().calls).toBe(1);
    expect(usage.totals().inputTokens).toBe(5);
    expect(usage.snapshot()[0].model).toBe("fake>m1");
    expect(usage.snapshot()[0].route).toBe("POST /ai/chat");
  });

  it("should run a buffered call", async () => {
    const result = await engine.generate({prompt: "hello", model: "fake>m1"});
    expect(await result.text).toBe("hi there");
    expect(usage.totals().calls).toBe(2);
  });

  it("should fall back to the configured default model", async () => {
    const result = await engine.generate({prompt: "hello"});
    expect(await result.text).toBe("hi there");
  });

  it("should convert UI messages", async () => {
    const result = await engine.generate({
      model: "fake>m1",
      messages: [{id: "m1", role: "user", parts: [{type: "text", text: "hello"}]}]
    });
    expect(await result.text).toBe("hi there");
  });

  it("should pass the model messages through untouched", async () => {
    const result = await engine.generate({model: "fake>m1", messages: [{role: "user", content: "hello"}]});
    expect(await result.text).toBe("hi there");
  });

  it("should accept instructions, sampling settings and a stop condition", async () => {
    const result = await engine.generate({
      model: "fake>m1",
      prompt: "hello",
      system: "you are terse",
      temperature: 0.2,
      maxOutputTokens: 8,
      stopSequences: ["\n\n"]
    });
    expect(await result.text).toBe("hi there");
  });

  it("should still run the caller's own end callback", async () => {
    const seen: Array<any> = [];
    const result = await engine.generate({model: "fake>m1", prompt: "hello", onEnd: (event: any): void => { seen.push(event); }});
    expect(await result.text).toBe("hi there");
    expect(seen).toHaveLength(1);
  });

  it("should build the tool set of a request scope", async () => {
    const scope = new AiToolScope({getInjector: (): Injector => parent}, new FakeRequest(), new FakeResponse());
    const tools = engine.toolSet(scope, ["list"]);
    expect(Object.keys(tools!)).toEqual(["list"]);
    const {instance} = await scope.instanceOf(scanTools({
      getAllMetadata: (): Map<any, any> => new Map([[FeatureModule, {providers: [NoteTools], controllers: []}]])
    })[0]);
    expect(await instance.list({})).toEqual(["first"]);
    scope.destroy();
  });

  it("should hand the tools of a call to the sdk", async () => {
    const scope = new AiToolScope({getInjector: (): Injector => parent}, new FakeRequest(), new FakeResponse());
    const result = await engine.stream({prompt: "hello", model: "fake>m1", scope, only: ["list"]});
    expect(await result.text).toBe("hi there");
    scope.destroy();
  });

  it("should take the retry and timeout defaults of a local family", async () => {
    const registry = await buildModelRegistry({
      providers: [{name: "local", type: "ollama", factory: fakeProvider}],
      separator: ">",
      default: "local>m1"
    });
    const local = new AiEngine(registry, [], new AiUsageTracker(), {separator: ">"});
    const result = await local.generate({prompt: "hello", model: "local>m1"});
    expect(await result.text).toBe("hi there");
    expect(registry.descriptorOf("local>m1")!.maxRetries).toBe(0);
  });

  it("should merge the tools configured on the application", async () => {
    const registry = await buildModelRegistry({
      providers: [{name: "fake", type: "factory", factory: fakeProvider}],
      separator: ">",
      default: "fake>m1"
    });
    const scope = new AiToolScope({getInjector: (): Injector => parent}, new FakeRequest(), new FakeResponse());
    const configured = new AiEngine(registry, [], new AiUsageTracker(), {
      separator: ">",
      tools: {handWritten: {description: "written by hand"}}
    });
    expect(Object.keys(configured.toolSet(scope)!)).toEqual(["handWritten"]);
    scope.destroy();
  });
});