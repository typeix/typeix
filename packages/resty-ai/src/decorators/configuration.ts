import {IProvider} from "@typeix/di";
import {createClassDecorator, defineMetadata, getMetadata} from "@typeix/metadata";
import {addBootstrapContributors, IBootstrapContribution, IBootstrapContributorList, IBootstrapContext} from "@typeix/modules";
import {isArray, isDefined, isFunction, isObject, isString} from "@typeix/utils";
import {AiEngine} from "../engine";
import {
  AI_CONFIGURATION,
  AI_ENGINE,
  AI_MODEL_REGISTRY,
  AI_TOOLS,
  AI_USAGE,
  AIServerConfig,
  AiProviderDescriptor,
  AiProviderType,
  AiToolDefinition
} from "../interfaces";
import {AiModelRegistry, buildModelRegistry} from "../models/registry";
import {AiUsageTracker} from "../session/usage";
import {scanTools} from "../tools/scanner";

/**
 * The provider families this package knows how to build.
 *
 * `ollama` and `vllm` are in the list because they are what an application declares, not because
 * they are separate SDK packages - both are presets of `openai-compatible`, see
 * `models/descriptors.ts`.
 */
const PROVIDER_TYPES: Array<AiProviderType> = [
  "openai", "anthropic", "google", "openai-compatible", "ollama", "vllm", "factory"
];

/** A provider namespace has to survive being a prefix of a model id. */
const PROVIDER_NAME = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

/**
 * Reject a configuration that cannot work, at class definition time.
 *
 * The type system already covers the shape; this catches the values TypeScript cannot see - a
 * duplicated provider namespace, a model id that could never resolve because the namespace holds
 * the separator, a negative limit. A failure here happens at boot, next to the declaration that
 * caused it, which is the habit `@StompConfiguration` set.
 *
 * @param config the configuration to check
 * @throws Error naming the option that is wrong
 */
function verifyConfiguration(config: AIServerConfig): void {
  const fail = (option: string, problem: string): never => {
    throw new Error(`@AIConfiguration: ${option} ${problem}`);
  };
  if (!isArray(config.providers)) {
    fail("providers", "must be an array");
  }
  const separator = config.separator ?? ":";
  if (!isString(separator) || separator.length === 0) {
    fail("separator", "must be a non empty string");
  }
  const names = new Set<string>();
  for (const provider of config.providers as Array<AiProviderDescriptor>) {
    if (!isObject(provider)) {
      fail("providers", "every entry must be an object");
    }
    if (!isString(provider.name) || !PROVIDER_NAME.test(provider.name)) {
      fail("providers", `name must start with a letter and contain only letters, digits, "_" and "-", received "${provider.name}"`);
    }
    if (provider.name.indexOf(separator) !== -1) {
      fail("providers", `name "${provider.name}" must not contain the separator "${separator}"`);
    }
    if (names.has(provider.name)) {
      fail("providers", `name "${provider.name}" is declared twice`);
    }
    names.add(provider.name);
    if (provider.type !== undefined && PROVIDER_TYPES.indexOf(provider.type) === -1) {
      fail("providers", `type of "${provider.name}" must be one of ${PROVIDER_TYPES.join(", ")}, received "${provider.type}"`);
    }
    if (provider.factory !== undefined && !isFunction(provider.factory)) {
      fail("providers", `factory of "${provider.name}" must be a function`);
    }
    if (provider.type === undefined && provider.factory === undefined) {
      fail("providers", `"${provider.name}" needs either a type or a factory`);
    }
  }
  if (config.default !== undefined && !isString(config.default)) {
    fail("default", "must be a model id string");
  }
  if (config.aliases !== undefined) {
    if (!isObject(config.aliases)) {
      fail("aliases", "must be an object of alias to model id");
    }
    for (const alias of Object.keys(config.aliases)) {
      if (!isString(config.aliases[alias])) {
        fail("aliases", `"${alias}" must map to a model id string`);
      }
    }
  }
  if (config.middleware !== undefined && !isArray(config.middleware)) {
    fail("middleware", "must be an array");
  }
  if (config.tools !== undefined && !isObject(config.tools)) {
    fail("tools", "must be an object of tool name to tool");
  }
  if (config.stream !== undefined && config.stream !== "ui" && config.stream !== "text") {
    fail("stream", `must be "ui" or "text", received "${config.stream}"`);
  }
  if (config.limits !== undefined) {
    if (!isObject(config.limits)) {
      fail("limits", "must be an object");
    }
    for (const option of ["maxSteps", "maxOutputTokens", "timeoutMs", "maxBodyBytes"] as const) {
      const value = config.limits[option];
      if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
        fail("limits", `${option} must be a positive integer, received ${value}`);
      }
    }
  }
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name AIConfiguration
 *
 * @description
 * Declare the AI provider configuration on the root module.
 *
 * `pipeAI(server, Application)` takes no provider setup, which keeps the bootstrap free of
 * transport options and puts them next to the rest of the application's declarations - the same
 * shape `@StompConfiguration`, `@GraphQLConfiguration` and `@GrpcConfiguration` use.
 *
 * The decorator publishes the AI services as **shared providers** during the graph build, in two
 * bootstrap phases:
 *
 * - before the graph exists: `AiModelRegistry` and `AiUsageTracker`, which need nothing but this
 *   configuration, so every module injector resolves the same instances
 * - after the graph exists: the tool set and `AiEngine`, which are built from what the application
 *   declared - toolsets are discovered from module metadata
 *
 * That is what makes `@Inject() engine: AiEngine` work in a feature module: module injectors are
 * siblings under one shared injector, so a value published there is visible from all of them, while
 * a value published on the root module injector is not.
 *
 * The decorator belongs on the class passed to **both** `pipeServer` and `pipeAI`. It is read from
 * the import graph, so applying it to a feature module publishes the same providers - but the root
 * module is the contract, and declaring it twice is not a second chance: the module closest to the
 * root wins, and the other configuration is silently ignored.
 *
 * `pipeAI(server, Class, config)` still accepts an explicit object. It is merged over the
 * decorator's values and wins on every key it sets. Setting a key the registry is built from -
 * `providers`, `default`, `aliases`, `separator`, `middleware` - rebuilds the registry and
 * republishes it on the shared injector, which keeps a test that needs another provider possible
 * without touching the class.
 *
 * The decorator cannot be used with `useSyncInjector: true`: building the provider registry is
 * asynchronous, and the sync injector never awaits a factory. The boot fails with a message saying
 * so instead of resolving a `Promise` as a service.
 *
 * @param config provider and route configuration
 * @returns `ClassDecorator`
 * @throws Error at declaration time for a value that cannot work
 *
 * @example
 * \@AIConfiguration({
 *   providers: [
 *     {name: "cloud", type: "openai", apiKey: process.env.OPENAI_API_KEY},
 *     {name: "ollama", type: "ollama"},
 *     {name: "gpu", type: "vllm", baseURL: "http://gpu-node:8000/v1"}
 *   ],
 *   default: "cloud>gpt-5-mini",
 *   limits: {maxSteps: 6, maxOutputTokens: 2048}
 * })
 * \@RootModule({shared_providers: [], controllers: [AgentController]})
 * class Application {}
 */
export function AIConfiguration(config: AIServerConfig = {}): ClassDecorator {
  if (config === null || typeof config !== "object") {
    throw new Error("@AIConfiguration: configuration must be an object");
  }
  verifyConfiguration(config);
  const decorate = createClassDecorator(AIConfiguration, config);
  return (target: Function): void => {
    decorate(target);
    /** copied, so a later mutation of the literal cannot change what pipeAI reads at boot */
    const declared: AIServerConfig = {...config};
    defineMetadata(AI_CONFIGURATION, declared, target);
    addBootstrapContributors(target, aiBootstrapContributors(declared));
  };
}

/**
 * The bootstrap contributors of one AI configuration.
 *
 * Split in two phases on purpose: the registry only needs the configuration, so it can be built
 * before any module injector exists and never has to be repaired afterwards; the engine needs the
 * tool scan, which reads module metadata, so it is built in the phase that has the graph.
 *
 * @param declared the configuration the decorator was given
 */
function aiBootstrapContributors(declared: AIServerConfig): IBootstrapContributorList {
  const usage: IProvider = {
    provide: AiUsageTracker,
    useFactory: () => new AiUsageTracker()
  };
  const registry: IProvider = {
    provide: AiModelRegistry,
    useFactory: () => buildModelRegistry(declared)
  };
  const before = (context: IBootstrapContext): IBootstrapContribution => {
    if (context.isSync) {
      throw new Error(
        "@AIConfiguration cannot be used with useSyncInjector: true - building the model registry needs " +
        "asynchronous providers, boot with the default injector"
      );
    }
    return {
      providers: [
        usage,
        aliasOf(AI_USAGE, usage),
        registry,
        aliasOf(AI_MODEL_REGISTRY, registry)
      ]
    };
  };
  const after = (context: IBootstrapContext): IBootstrapContribution => {
    const tools: IProvider = {
      provide: AI_TOOLS,
      useFactory: () => scanTools(context.moduleInjector)
    };
    const engine: IProvider = {
      provide: AiEngine,
      providers: [registry, usage, tools],
      useFactory: (modelRegistry: AiModelRegistry, tracker: AiUsageTracker, discovered: Array<AiToolDefinition>) =>
        new AiEngine(modelRegistry, discovered, tracker, declared)
    };
    return {
      providers: [tools, engine, aliasOf(AI_ENGINE, engine)]
    };
  };
  return {before: [before], after: [after]};
}

/**
 * A second token for one provider.
 *
 * Both spellings of an AI service are public - the class token an application injects and the string
 * token a package reads - and they have to resolve to the same instance.
 *
 * @param token the second token
 * @param provider the provider owning the instance
 */
function aliasOf(token: any, provider: IProvider): IProvider {
  return {
    provide: token,
    providers: [provider],
    useFactory: (value: any) => value
  };
}

/**
 * @since 9.6.0
 * @function
 * @name aiConfigurationOf
 *
 * @description
 * The configuration declared by `@AIConfiguration`, if any.
 *
 * @param target the root module class
 * @returns the declared configuration, or `undefined` when the decorator is absent
 */
export function aiConfigurationOf(target: Function): AIServerConfig | undefined {
  return getMetadata(AI_CONFIGURATION, target) as AIServerConfig | undefined;
}

/**
 * @since 9.6.0
 * @function
 * @name mergeAIConfiguration
 *
 * @description
 * Combine the declared configuration with an explicit one.
 *
 * The explicit object wins on every key it sets. `limits` is merged per key rather than replaced,
 * so an argument that only changes `maxSteps` keeps the declared `maxBodyBytes`. `providers` and
 * `aliases` are merged by name and by alias, so an explicit object can add a provider or override
 * one alias without repeating the whole list. `middleware` is concatenated, declared first, because
 * a middleware chain is an order and not a set.
 *
 * @param declared configuration from `@AIConfiguration`
 * @param explicit configuration passed to `pipeAI`
 * @returns the effective configuration
 */
export function mergeAIConfiguration(
  declared: AIServerConfig | undefined,
  explicit: AIServerConfig | undefined
): AIServerConfig {
  if (declared === undefined && explicit === undefined) {
    return {};
  }
  const base = declared ?? {};
  const override = explicit ?? {};
  const providers = [...(base.providers ?? [])];
  for (const provider of override.providers ?? []) {
    const index = providers.findIndex(item => item.name === provider.name);
    if (index === -1) {
      providers.push(provider);
    } else {
      providers[index] = {...providers[index], ...provider};
    }
  }
  const merged: AIServerConfig = {
    ...base,
    ...override,
    providers,
    limits: {...(base.limits ?? {}), ...(override.limits ?? {})},
    aliases: {...(base.aliases ?? {}), ...(override.aliases ?? {})},
    middleware: [...(base.middleware ?? []), ...(override.middleware ?? [])]
  };
  if (isDefined(base.stream) && override.stream === undefined) {
    merged.stream = base.stream;
  }
  return merged;
}
