import {isArray} from "@typeix/utils";
import {aiSdk} from "../helpers/sdk";
import {AiCapabilities, AIServerConfig, AiProviderDescriptor} from "../interfaces";
import {capabilitiesOf} from "./capabilities";
import {buildProvider, withDefaults} from "./descriptors";

/**
 * @since 9.6.0
 * @class
 * @name AiModelRegistry
 *
 * @description
 * Resolves a model id to a language model.
 *
 * The id resolution itself is the SDK provider registry - it knows how each provider family exposes
 * its models, it takes the separator, and it applies the middleware chain once per model. What this
 * class adds is what an application needs on top: aliases, a default, the descriptor behind a model
 * so a route can be checked for capability at boot, and a clear error naming the known providers
 * when an id does not resolve.
 *
 * Published on the shared injector under `AI_MODEL_REGISTRY` before the module graph is built, so a
 * controller or a service in any module can take it through `@Inject()`.
 */
export class AiModelRegistry {
  private readonly cache = new Map<string, any>();

  constructor(
    private readonly sdk: any,
    private readonly registry: any,
    private readonly descriptors: Map<string, AiProviderDescriptor>,
    private readonly aliases: Record<string, string>,
    private readonly separator: string,
    private readonly fallbackModel?: string
  ) {
  }

  /**
   * The language model of a model id.
   *
   * @param id model id, alias, or `"provider>model"`; the configured default when omitted
   * @returns the model, wrapped with the configured middleware
   * @throws Error when no model is configured or the id cannot be resolved
   */
  languageModel(id?: string): any {
    const resolved = this.resolveId(id);
    const hit = this.cache.get(resolved);
    if (hit !== undefined) {
      return hit;
    }
    if (this.registry === undefined) {
      throw new Error("@typeix/resty-ai: no provider is configured, declare one on @AIConfiguration({providers})");
    }
    let model: any;
    try {
      model = this.registry.languageModel(resolved);
    } catch (error) {
      throw new Error(
        `@typeix/resty-ai: cannot resolve the model "${resolved}" - ${messageOf(error)}. ` +
        `Declared providers: ${this.providerNames().join(", ") || "none"}`
      );
    }
    this.cache.set(resolved, model);
    return model;
  }

  /**
   * The embedding model of a model id.
   *
   * @param id model id, alias, or `"provider>model"`
   * @returns the embedding model
   */
  embeddingModel(id: string): any {
    const resolved = this.resolveId(id);
    if (this.registry === undefined) {
      throw new Error("@typeix/resty-ai: no provider is configured, declare one on @AIConfiguration({providers})");
    }
    return this.registry.embeddingModel(resolved);
  }

  /**
   * Whether a model id resolves.
   *
   * The alias is expanded and the namespace has to be one that was declared, so this answers the
   * question a boot diagnostic asks: would `@Chat({model})` find a provider?
   *
   * @param id model id, alias, or `"provider>model"`
   */
  has(id: string): boolean {
    try {
      return this.descriptors.has(this.resolveId(id).split(this.separator)[0]);
    } catch {
      return false;
    }
  }

  /**
   * The descriptor a model id belongs to.
   * @param id model id, alias, or `"provider>model"`
   */
  descriptorOf(id?: string): AiProviderDescriptor | undefined {
    let resolved: string;
    try {
      resolved = this.resolveId(id);
    } catch {
      return undefined;
    }
    return this.descriptors.get(resolved.split(this.separator)[0]);
  }

  /**
   * What the model of an id can do.
   * @param id model id, alias, or `"provider>model"`
   */
  capabilitiesOf(id?: string): AiCapabilities | undefined {
    const descriptor = this.descriptorOf(id);
    return descriptor === undefined ? undefined : capabilitiesOf(descriptor);
  }

  /**
   * Every model id this registry can serve, aliases included.
   */
  list(): Array<string> {
    const result: Array<string> = [];
    for (const [name, descriptor] of this.descriptors) {
      result.push(`${name}${this.separator}*`);
      for (const model of descriptor.models ?? []) {
        result.push(`${name}${this.separator}${model}`);
      }
    }
    result.push(...Object.keys(this.aliases));
    return result;
  }

  /**
   * The declared provider namespaces.
   */
  providerNames(): Array<string> {
    return [...this.descriptors.keys()];
  }

  /**
   * Expand an id through the alias map, refusing a cycle.
   *
   * Aliases are resolved here rather than published as an SDK provider namespace, so `@Chat({model:
   * "fast"})` reads as a name and not as `aliases>fast`.
   *
   * @param id the requested id
   * @param seen ids already visited on this path
   */
  private expand(id: string, seen: Set<string>): string {
    const alias = this.aliases[id];
    if (alias === undefined) {
      return id;
    }
    if (seen.has(id)) {
      throw new Error(`@typeix/resty-ai: the alias "${id}" points at itself`);
    }
    seen.add(id);
    return this.expand(alias, seen);
  }

  /**
   * The id a route ends up calling.
   * @param id the requested id, may be undefined
   */
  private resolveId(id?: string): string {
    const requested = id ?? this.fallbackModel;
    if (requested === undefined || requested === "") {
      throw new Error(
        "@typeix/resty-ai: no model to call, name one on the route or set \"default\" on @AIConfiguration"
      );
    }
    return this.expand(requested, new Set<string>());
  }
}

/**
 * @since 9.6.0
 * @function
 * @name buildModelRegistry
 *
 * @description
 * Build the registry of a booted application.
 *
 * Every provider instance is built once, here, at boot - a provider is stateless and cheap, and
 * building it per request would put a `require` and a factory call on the hot path. The middleware
 * chain is handed to the SDK registry, which applies it to every model it resolves.
 *
 * @param config the effective configuration
 * @returns the registry
 * @throws Error naming the package to install when a declared family is missing
 */
export async function buildModelRegistry(config: AIServerConfig): Promise<AiModelRegistry> {
  const sdk = aiSdk();
  const descriptors = new Map<string, AiProviderDescriptor>();
  const providers: Record<string, any> = {};
  for (const declared of config.providers ?? []) {
    const descriptor = withDefaults(declared);
    providers[descriptor.name] = await buildProvider(descriptor);
    descriptors.set(descriptor.name, descriptor);
  }
  const separator = config.separator ?? ":";
  const options: Record<string, any> = {separator};
  if (isArray(config.middleware) && config.middleware.length > 0) {
    options.languageModelMiddleware = config.middleware;
  }
  const registry = descriptors.size === 0 ? undefined : sdk.createProviderRegistry(providers, options);
  return new AiModelRegistry(sdk, registry, descriptors, config.aliases ?? {}, separator, config.default);
}

/**
 * A message for a thrown value
 * @param error the failure
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
