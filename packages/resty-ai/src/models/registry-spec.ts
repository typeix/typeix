import {AiModelRegistry, buildModelRegistry} from "./registry";
import {capabilitiesOf, DEFAULT_CAPABILITIES, verifyRouteCapabilities} from "./capabilities";
import {withDefaults, buildProvider, PROVIDER_PRESETS} from "./descriptors";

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
    expect(registry.descriptorOf("fake>m1").name).toBe("fake");
    expect(registry.descriptorOf("nowhere>m1")).toBeUndefined();
    expect(registry.capabilitiesOf("fake>m1")).toEqual(DEFAULT_CAPABILITIES.ollama);
    expect(registry.capabilitiesOf("nowhere>m1")).toBeUndefined();
  });
});

describe("provider descriptors", () => {

  it("should fill in the defaults of a local family", () => {
    const ollama = withDefaults({name: "local", type: "ollama"});
    expect(ollama.baseURL).toBe(PROVIDER_PRESETS.ollama.baseURL);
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
