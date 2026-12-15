import {loadPackage} from "../helpers/sdk";
import {AiProviderDescriptor, AiProviderType} from "../interfaces";

/**
 * What each provider family is built from.
 *
 * `ollama` and `vllm` share the `openai-compatible` package on purpose: both servers speak the
 * OpenAI wire format, and there is no `@ai-sdk/vllm` on npm. The family still gets its own type
 * because what an application declares, and the defaults it gets, are different.
 */
export interface ProviderPackage {
  /** npm package that builds the provider */
  package: string;
  /** factory exported by that package */
  factory: string;
  /** environment variable the API key is read from when the descriptor does not carry one */
  envKey?: string;
}

export const PROVIDER_PACKAGES: Record<AiProviderType, ProviderPackage> = {
  openai: {package: "@ai-sdk/openai", factory: "createOpenAI", envKey: "OPENAI_API_KEY"},
  anthropic: {package: "@ai-sdk/anthropic", factory: "createAnthropic", envKey: "ANTHROPIC_API_KEY"},
  google: {package: "@ai-sdk/google", factory: "createGoogleGenerativeAI", envKey: "GOOGLE_API_KEY"},
  "openai-compatible": {package: "@ai-sdk/openai-compatible", factory: "createOpenAICompatible"},
  ollama: {package: "@ai-sdk/openai-compatible", factory: "createOpenAICompatible"},
  vllm: {package: "@ai-sdk/openai-compatible", factory: "createOpenAICompatible"},
  factory: {package: "", factory: ""}
};

/**
 * Defaults of the families that are not a first party SDK provider.
 *
 * A local server is a different failure mode from a cloud one: a 429 deserves a retry, an unloaded
 * model behind a GPU node deserves one clear error. Hence `maxRetries: 0` and the conventional
 * ports, which is also what makes `type: "ollama"` work with no configuration at all.
 */
export const PROVIDER_PRESETS: Partial<Record<AiProviderType, Partial<AiProviderDescriptor>>> = {
  ollama: {baseURL: "http://127.0.0.1:11434/v1", maxRetries: 0},
  vllm: {baseURL: "http://localhost:8000/v1", maxRetries: 0}
};

/**
 * The descriptor with the preset and environment defaults of its family applied.
 *
 * @param descriptor the descriptor as declared
 * @returns a descriptor with every default filled in
 */
export function withDefaults(descriptor: AiProviderDescriptor): AiProviderDescriptor {
  const type = descriptor.type;
  const preset = type === undefined ? {} : (PROVIDER_PRESETS[type] ?? {});
  const env = type === undefined ? undefined : PROVIDER_PACKAGES[type]?.envKey;
  return {
    ...preset,
    ...descriptor,
    apiKey: descriptor.apiKey ?? (env !== undefined ? process.env[env] : undefined),
    baseURL: descriptor.baseURL ?? preset.baseURL
  };
}

/**
 * Build one provider instance.
 *
 * The package is required here and nowhere else, so an application that only declares an `ollama`
 * descriptor never loads `@ai-sdk/anthropic`. A factory that returns a promise is awaited, which is
 * what lets an application build a provider from asynchronous configuration.
 *
 * @param descriptor the descriptor, already passed through {@link withDefaults}
 * @returns the SDK provider instance
 * @throws Error naming the package to install when the family needs one that is not there
 */
export async function buildProvider(descriptor: AiProviderDescriptor): Promise<any> {
  if (descriptor.factory !== undefined) {
    return await descriptor.factory();
  }
  const info = descriptor.type === undefined ? undefined : PROVIDER_PACKAGES[descriptor.type];
  if (info === undefined) {
    /**
     * `@AIConfiguration` refuses an unknown type at declaration time, but the object `pipeAI`
     * merges in never passes through that check, so the family is verified here as well.
     */
    throw new Error(`@typeix/resty-ai: unknown provider type "${descriptor.type}"`);
  }
  const loaded = loadPackage(info.package, `install it with: npm install ${info.package}`);
  const factory = loaded?.[info.factory];
  if (typeof factory !== "function") {
    throw new Error(
      `@typeix/resty-ai: "${info.package}" does not export "${info.factory}", the installed version does not match the peer range`
    );
  }
  const options: Record<string, any> = {...descriptor.options};
  if (descriptor.type === "openai-compatible" || descriptor.type === "ollama" || descriptor.type === "vllm") {
    /** `createOpenAICompatible` names the provider, it has no default */
    options.name = descriptor.name;
    options.baseURL = descriptor.baseURL;
    if (descriptor.apiKey !== undefined) {
      options.apiKey = descriptor.apiKey;
    }
    if (descriptor.headers !== undefined) {
      options.headers = descriptor.headers;
    }
    if (descriptor.includeUsage !== undefined) {
      options.includeUsage = descriptor.includeUsage;
    }
    return factory(options);
  }
  if (descriptor.apiKey !== undefined) {
    options.apiKey = descriptor.apiKey;
  }
  if (descriptor.baseURL !== undefined) {
    options.baseURL = descriptor.baseURL;
  }
  if (descriptor.headers !== undefined) {
    options.headers = descriptor.headers;
  }
  return factory(options);
}
