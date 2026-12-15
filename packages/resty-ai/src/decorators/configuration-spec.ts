import {AIServerConfig} from "../interfaces";
import {AIConfiguration, aiConfigurationOf, mergeAIConfiguration} from "../decorators/configuration";

/**
 * Every configuration under test carries one provider: `@AIConfiguration` refuses a declaration
 * that could never serve a model.
 */
const ONE = [{name: "a", type: "openai" as const}];

describe("@AIConfiguration", () => {

  it("should publish the configuration on the class", () => {
    @AIConfiguration({providers: [{name: "cloud", type: "openai"}], default: "cloud>gpt"})
    class Configured {
    }

    expect(aiConfigurationOf(Configured)).toEqual({providers: [{name: "cloud", type: "openai"}], default: "cloud>gpt"});
  });

  it("should answer undefined for a class without the decorator", () => {
    class Plain {
    }

    expect(aiConfigurationOf(Plain)).toBeUndefined();
  });

  it("should copy the configuration, so a later mutation cannot reach the boot", () => {
    const config: AIServerConfig = {providers: ONE, default: "a>1"};
    @AIConfiguration(config)
    class Configured {
    }

    config.default = "a>2";
    config.providers!.push({name: "late", type: "openai"});
    expect(aiConfigurationOf(Configured)!.default).toBe("a>1");
  });

  it("should refuse a configuration that is not an object", () => {
    expect(() => AIConfiguration(null as any)).toThrow(/must be an object/);
  });

  it("should refuse a configuration without a provider", () => {
    expect(() => AIConfiguration({default: "a>1"} as any)).toThrow(/providers must be an array/);
  });

  it("should refuse a duplicated provider name", () => {
    expect(() => AIConfiguration({providers: [{name: "a", type: "openai"}, {name: "a", type: "anthropic"}]}))
      .toThrow(/declared twice/);
  });

  it("should refuse a name that cannot be a namespace", () => {
    expect(() => AIConfiguration({providers: [{name: "9lives", type: "openai"}]})).toThrow(/name must start with a letter/);
    expect(() => AIConfiguration({providers: [{name: "a>b", type: "openai"}], separator: ">"}))
      .toThrow(/name must start with a letter/);
    /** a separator built from the allowed characters is only caught by the namespace check */
    expect(() => AIConfiguration({providers: [{name: "a_b", type: "openai"}], separator: "_"}))
      .toThrow(/must not contain the separator/);
  });

  it("should refuse an unknown provider type", () => {
    expect(() => AIConfiguration({providers: [{name: "a", type: "gopher" as any}]})).toThrow(/must be one of/);
  });

  it("should refuse a provider that is neither typed nor built", () => {
    expect(() => AIConfiguration({providers: [{name: "a"}] as any})).toThrow(/needs either a type or a factory/);
  });

  it("should refuse a factory that is not a function", () => {
    expect(() => AIConfiguration({providers: [{name: "a", factory: 1 as any}]})).toThrow(/must be a function/);
  });

  it("should refuse a limit that is not a positive integer", () => {
    expect(() => AIConfiguration({providers: ONE, limits: {maxSteps: 0}})).toThrow(/positive integer/);
    expect(() => AIConfiguration({providers: ONE, limits: {timeoutMs: 1.5}})).toThrow(/positive integer/);
  });

  it("should refuse a wire format that is not known", () => {
    expect(() => AIConfiguration({providers: ONE, stream: "grpc" as any})).toThrow(/must be "ui" or "text"/);
  });

  it("should refuse an alias that does not map to a model id", () => {
    expect(() => AIConfiguration({providers: ONE, aliases: {fast: 1 as any}})).toThrow(/must map to a model id string/);
  });
});

describe("mergeAIConfiguration", () => {

  it("should answer an empty configuration when nothing was declared", () => {
    expect(mergeAIConfiguration(undefined, undefined)).toEqual({});
  });

  it("should let the explicit object win", () => {
    const merged = mergeAIConfiguration(
      {providers: [{name: "a", type: "openai"}], default: "a>1", separator: ":"},
      {default: "a>2"}
    );
    expect(merged.default).toBe("a>2");
    expect(merged.separator).toBe(":");
  });

  it("should merge limits per key", () => {
    const merged = mergeAIConfiguration(
      {limits: {maxSteps: 3, maxBodyBytes: 10}},
      {limits: {maxSteps: 9}}
    );
    expect(merged.limits).toEqual({maxSteps: 9, maxBodyBytes: 10});
  });

  it("should merge providers by name and append the new ones", () => {
    const merged = mergeAIConfiguration(
      {providers: [{name: "a", type: "openai", baseURL: "one"}, {name: "b", type: "google"}]},
      {providers: [{name: "a", apiKey: "key"}, {name: "c", type: "ollama"}]}
    );
    expect(merged.providers).toEqual([
      {name: "a", type: "openai", baseURL: "one", apiKey: "key"},
      {name: "b", type: "google"},
      {name: "c", type: "ollama"}
    ]);
  });

  it("should merge aliases and concatenate middleware", () => {
    const first = {name: "first"} as any;
    const second = {name: "second"} as any;
    const merged = mergeAIConfiguration(
      {aliases: {fast: "a>1"}, middleware: [first]},
      {aliases: {fast: "b>2", slow: "b>3"}, middleware: [second]}
    );
    expect(merged.aliases).toEqual({fast: "b>2", slow: "b>3"});
    expect(merged.middleware).toEqual([first, second]);
  });
});
