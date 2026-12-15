import {AiModelRegistry, buildModelRegistry} from "./registry";
import {capabilitiesOf, DEFAULT_CAPABILITIES, verifyRouteCapabilities} from "./capabilities";
import {withDefaults, buildProvider, PROVIDER_PRESETS} from "./descriptors";
import {aiSdk} from "../helpers/sdk";

/**
 * The SDK test doubles live behind the `ai/test` subpath, which Node resolves at runtime but the
 * CommonJS resolution this package compiles with does not - hence the require, and hence the
 * untyped binding rather than an import that would not typecheck.
 */
const {MockLanguageModelV4, MockProviderV4} = require("ai/test");

/**
 * A provider the SDK registry accepts: an object with a `languageModel` accessor.
 *
 * The models themselves are plain objects here - the registry only hands them out, it never calls
 * them, and a spec that needs a working model builds a real one.
 */
function fakeProvider(models: Record<string, any> = {}): any {
  return {
    specificationVersion: "v4",
    languageModel: (id: string): any => models[id] ?? {specificationVersion: "v4", provider: "fake", modelId: id},
    embeddingModel: (id: string): any => ({embeddingModel: id})
  };
}

function descriptor(name = "fake", extra: Record<string, any> = {}): any {
  return {name, type: "factory", factory: () => fakeProvider(), ...extra};
}

describe("AiModelRegistry", () => {

  it("should resolve the configured default", async () => {
    const registry = await buildModelRegistry({providers: [descriptor()], separator: ">", default: "fake>m1"});
    expect(registry.languageModel()).toBeDefined();
    expect(registry.languageModel("fake>m1")).toBe(registry.languageModel());
  });

  it("should resolve an alias, and only expand it once", async () => {
    const registry = await buildModelRegistry({
      providers: [descriptor()], separator: ">", aliases: {fast: "fake>m1", quicker: "fast"}
    });
    expect(registry.languageModel("quicker")).toBe(registry.languageModel("fake>m1"));
  });

  it("should refuse an alias that points at itself", async () => {
    const registry = await buildModelRegistry({
      providers: [descriptor()], separator: ">", aliases: {a: "b", b: "a"}
    });
    expect(() => registry.languageModel("a")).toThrow(/points at itself/);
  });

  it("should refuse a model no provider serves", async () => {
    const registry = await buildModelRegistry({providers: [descriptor()], separator: ">"});
    expect(() => registry.languageModel("nowhere>m1")).toThrow(/cannot resolve the model "nowhere>m1"/);
    expect(() => registry.languageModel("nowhere>m1")).toThrow(/Declared providers: fake/);
  });

  it("should refuse a call when nothing is configured", async () => {
    const registry = await buildModelRegistry({});
    expect(() => registry.languageModel("fake>m1")).toThrow(/no provider is configured/);
    expect(() => registry.embeddingModel("fake>e1")).toThrow(/no provider is configured/);
    expect(registry.has("fake>m1")).toBe(false);
  });

  it("should refuse a call when no model was named", async () => {
    const registry = await buildModelRegistry({providers: [descriptor()], separator: ">"});
    expect(() => registry.languageModel()).toThrow(/no model to call/);
  });

  it("should hand out the embedding model of a provider", async () => {
    const registry = await buildModelRegistry({providers: [descriptor()], separator: ">"});
    expect(registry.embeddingModel("fake>e1")).toEqual({embeddingModel: "e1"});
  });

  it("should answer which models and providers exist", async () => {
    const registry = await buildModelRegistry({
      providers: [descriptor("fake", {models: ["m1", "m2"]})], separator: ">", aliases: {fast: "fake>m1"}
    });
    expect(registry.providerNames()).toEqual(["fake"]);
    expect(registry.has("fake>m1")).toBe(true);
    expect(registry.has("fast")).toBe(true);
    expect(registry.has("nowhere>m1")).toBe(false);
    expect(registry.list()).toContain("fake>m2");
    expect(registry.list()).toContain("fast");
  });

  it("should name the descriptor and the capabilities behind a model", async () => {
    const registry = await buildModelRegistry({
      providers: [descriptor("fake", {type: "ollama"})], separator: ">"
    });
    expect(registry.descriptorOf("fake>m1")!.name).toBe("fake");
    expect(registry.descriptorOf("nowhere>m1")).toBeUndefined();
    expect(registry.capabilitiesOf("fake>m1")).toEqual(DEFAULT_CAPABILITIES.ollama);
    expect(registry.capabilitiesOf("nowhere>m1")).toBeUndefined();
  });
});

describe("provider descriptors", () => {

  it("should fill in the defaults of a local family", () => {
    const ollama = withDefaults({name: "local", type: "ollama"});
    expect(ollama.baseURL).toBe(PROVIDER_PRESETS.ollama!.baseURL);
    expect(ollama.maxRetries).toBe(0);
    const vllm = withDefaults({name: "gpu", type: "vllm", baseURL: "http://elsewhere:1/v1"});
    expect(vllm.baseURL).toBe("http://elsewhere:1/v1");
  });

  it("should read the API key of a family from the environment", () => {
    const previous = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "from-env";
    try {
      expect(withDefaults({name: "cloud", type: "openai"}).apiKey).toBe("from-env");
    } finally {
      if (previous === undefined) {
        delete process.env.OPENAI_API_KEY;
      } else {
        process.env.OPENAI_API_KEY = previous;
      }
    }
  });

  it("should let the descriptor win over the environment", () => {
    const openai = withDefaults({name: "cloud", type: "openai", apiKey: "explicit"});
    expect(openai.apiKey).toBe("explicit");
  });

  it("should build a provider through a factory", async () => {
    const built = await buildProvider(withDefaults({name: "x", type: "factory", factory: () => ({built: true})}));
    expect(built).toEqual({built: true});
  });

  it("should await a factory that returns a promise", async () => {
    const built = await buildProvider(withDefaults({name: "x", type: "factory", factory: async () => ({late: true})}));
    expect(built).toEqual({late: true});
  });

  it("should build an openAI compatible provider with the name it needs", async () => {
    const built = await buildProvider(withDefaults({
      name: "local", type: "openai-compatible", baseURL: "http://localhost:1/v1", includeUsage: true
    }));
    expect(built).toBeDefined();
    expect(typeof built.languageModel).toBe("function");
  });

  it("should build a first party provider with its credentials", async () => {
    const built = await buildProvider(withDefaults({
      name: "cloud", type: "openai", apiKey: "key", baseURL: "http://localhost:1/v1", headers: {"x-test": "1"}
    }));
    expect(built).toBeDefined();
  });

  it("should refuse a family it does not know", async () => {
    await expect(buildProvider({name: "x", type: "gopher" as any}))
      .rejects.toThrow(/unknown provider type "gopher"/);
  });
});

describe("capabilities", () => {

  it("should merge the family default with what the application declared", () => {
    expect(capabilitiesOf({name: "a", type: "openai"})).toEqual(DEFAULT_CAPABILITIES.openai);
    expect(capabilitiesOf({name: "a", type: "openai", capabilities: {tools: false}}))
      .toEqual({...DEFAULT_CAPABILITIES.openai, tools: false});
  });

  it("should treat an untyped descriptor as a factory", () => {
    expect(capabilitiesOf({name: "a"} as any)).toEqual(DEFAULT_CAPABILITIES.factory);
  });

  it("should report a tool list the model cannot reach", () => {
    const diagnostics = verifyRouteCapabilities(
      [{route: "POST /ai/chat", kind: "chat", model: "shim>m1", tools: ["order.find"]}],
      () => ({tools: false, structuredOutput: false, streaming: true}),
      false
    );
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].level).toBe("warn");
    expect(diagnostics[0].message).toContain("order.find");
  });

  it("should report structured output a shim cannot enforce", () => {
    const diagnostics = verifyRouteCapabilities(
      [{route: "POST /ai/summarize", kind: "complete", model: "shim>m1", output: true}],
      () => ({tools: true, structuredOutput: false, streaming: true}),
      true
    );
    expect(diagnostics[0].level).toBe("error");
    expect(diagnostics[0].message).toContain("structured output");
  });

  it("should report a chat route on a model that does not stream", () => {
    const diagnostics = verifyRouteCapabilities(
      [{route: "POST /ai/chat", kind: "chat", model: "x>m1"}],
      () => ({streaming: false}),
      false
    );
    expect(diagnostics[0].message).toContain("streaming");
  });

  it("should stay quiet when everything lines up", () => {
    const diagnostics = verifyRouteCapabilities(
      [{route: "POST /ai/chat", kind: "chat", model: "cloud>m1", tools: ["a"]}],
      () => DEFAULT_CAPABILITIES.openai,
      false
    );
    expect(diagnostics).toEqual([]);
    expect(verifyRouteCapabilities([{route: "POST /x", kind: "chat"}], () => undefined, false)).toEqual([]);
  });
});

/**
 * The bridge between `@AIConfiguration({middleware})` and the models.
 *
 * This package never wraps a model itself: the chain is handed to `createProviderRegistry`, which
 * applies it to every model it resolves. What is therefore worth proving is only that the hand off
 * happens and that the SDK honours it - a recording middleware on one side, a provider that reports
 * the parameters it was finally called with on the other.
 */
describe("middleware bridge", () => {

  const usage = {
    inputTokens: {total: 11, noCache: 11, cacheRead: 0, cacheWrite: 0},
    outputTokens: {total: 7, text: 7, reasoning: 0}
  };

  /** the hooks and the provider call, in the order they ran */
  let seen: Array<any>;

  /** a fresh stream per call: a `ReadableStream` has a single consumer */
  function textStream(): ReadableStream {
    return new ReadableStream({
      start(controller): void {
        controller.enqueue({type: "stream-start", warnings: []});
        controller.enqueue({type: "text-start", id: "0"});
        controller.enqueue({type: "text-delta", id: "0", delta: "hi"});
        controller.enqueue({type: "text-end", id: "0"});
        controller.enqueue({type: "finish", finishReason: "stop", usage});
        controller.close();
      }
    });
  }

  /**
   * A provider whose model reports the parameters it was called with.
   *
   * @param namespace the provider name, so two of them can be told apart
   * @returns the provider, and the bare model behind it
   */
  function recordingProvider(namespace = "fake"): {model: any; provider: any} {
    const model = new MockLanguageModelV4({
      provider: namespace,
      modelId: "m1",
      doGenerate: async (options: any): Promise<any> => {
        seen.push({hook: "doGenerate", temperature: options.temperature});
        return {content: [{type: "text", text: "hi"}], finishReason: "stop", usage};
      },
      doStream: async (options: any): Promise<any> => {
        seen.push({hook: "doStream", temperature: options.temperature});
        return {stream: textStream()};
      }
    });
    return {model, provider: new MockProviderV4({languageModels: {m1: model}})};
  }

  /**
   * A middleware that records what it was handed and rewrites the temperature.
   *
   * @param name tells the middlewares of the ordering case apart
   * @param temperature the value the rest of the chain and the provider should see
   */
  function recorder(name: string, temperature: number): any {
    return {
      specificationVersion: "v4",
      transformParams: async ({type, params}: any): Promise<any> => {
        seen.push({hook: `transform:${name}`, type, temperature: params.temperature});
        return {...params, temperature};
      },
      wrapGenerate: async ({doGenerate, params}: any): Promise<any> => {
        seen.push({hook: `wrapGenerate:${name}`, temperature: params.temperature});
        return doGenerate(params);
      },
      wrapStream: async ({doStream, params}: any): Promise<any> => {
        seen.push({hook: `wrapStream:${name}`, temperature: params.temperature});
        return doStream(params);
      }
    };
  }

  /**
   * A registry over one recording provider.
   *
   * @param middleware the chain `@AIConfiguration` would have declared
   */
  async function registryOf(middleware?: Array<any>): Promise<{registry: AiModelRegistry; bare: any}> {
    const {model, provider} = recordingProvider();
    const registry = await buildModelRegistry({
      providers: [{name: "fake", type: "factory", factory: () => provider}],
      separator: ">",
      middleware
    });
    return {registry, bare: model};
  }

  beforeEach(() => {
    seen = [];
  });

  it("should hand out a model the sdk wrapped with the configured middleware", async () => {
    const {registry, bare} = await registryOf([recorder("first", 0.5)]);
    const model = registry.languageModel("fake>m1");
    expect(model).not.toBe(bare);
    /** the wrapper keeps the identity a route names a model by */
    expect(model.specificationVersion).toBe("v4");
    expect(model.provider).toBe("fake");
    expect(model.modelId).toBe("m1");
    /**
     * The SDK registry builds a fresh wrapper per lookup, so the cache in `AiModelRegistry` is what
     * keeps one model - and one wrap - per id for the life of the application.
     */
    expect(registry.languageModel("fake>m1")).toBe(model);
  });

  it("should run the middleware before the call, and let its change reach the provider", async () => {
    const {registry} = await registryOf([recorder("first", 0.5)]);
    await aiSdk().generateText({model: registry.languageModel("fake>m1"), prompt: "hi", temperature: 0.9});
    expect(seen).toEqual([
      {hook: "transform:first", type: "generate", temperature: 0.9},
      {hook: "wrapGenerate:first", temperature: 0.5},
      {hook: "doGenerate", temperature: 0.5}
    ]);
  });

  it("should tell a streaming call from a buffered one", async () => {
    const {registry} = await registryOf([recorder("first", 0.5)]);
    const sdk = aiSdk();
    const model = registry.languageModel("fake>m1");
    await sdk.generateText({model, prompt: "hi", temperature: 0.9});
    await sdk.streamText({model, prompt: "hi", temperature: 0.9}).text;
    expect(seen.map(item => item.hook)).toEqual([
      "transform:first", "wrapGenerate:first", "doGenerate",
      "transform:first", "wrapStream:first", "doStream"
    ]);
    expect(seen.filter(item => item.type !== undefined).map(item => item.type)).toEqual(["generate", "stream"]);
  });

  it("should apply the chain in the declared order", async () => {
    const {registry} = await registryOf([recorder("outer", 0.1), recorder("inner", 0.2)]);
    await aiSdk().generateText({model: registry.languageModel("fake>m1"), prompt: "hi", temperature: 0.9});
    /**
     * The first middleware transforms first and the last sits directly around the model, so each one
     * sees what the one before it produced. That is what makes the concatenation in
     * `mergeAIConfiguration` an order and not a set.
     */
    expect(seen.map(item => `${item.hook}:${item.temperature}`)).toEqual([
      "transform:outer:0.9", "wrapGenerate:outer:0.1",
      "transform:inner:0.1", "wrapGenerate:inner:0.2",
      "doGenerate:0.2"
    ]);
  });

  it("should wrap the models of every declared provider", async () => {
    const first = recordingProvider("fake");
    const second = recordingProvider("other");
    const registry = await buildModelRegistry({
      providers: [
        {name: "fake", type: "factory", factory: () => first.provider},
        {name: "other", type: "factory", factory: () => second.provider}
      ],
      separator: ">",
      middleware: [recorder("only", 0.5)]
    });
    await aiSdk().generateText({model: registry.languageModel("fake>m1"), prompt: "hi"});
    await aiSdk().generateText({model: registry.languageModel("other>m1"), prompt: "hi"});
    expect(seen.filter(item => item.hook === "transform:only")).toHaveLength(2);
    expect(seen.filter(item => item.hook === "doGenerate").map(item => item.temperature)).toEqual([0.5, 0.5]);
  });

  it("should leave the model bare when no middleware is configured", async () => {
    const {registry, bare} = await registryOf();
    expect(registry.languageModel("fake>m1")).toBe(bare);
    const empty = await registryOf([]);
    expect(empty.registry.languageModel("fake>m1")).toBe(empty.bare);
    expect(seen).toEqual([]);
  });
});
