import {IProvider} from "@typeix/di";

/**
 * @since 9.6.0
 * @interface
 * @name AIModuleRecord
 *
 * @description
 * The part of a module record the scanners read.
 *
 * `@typeix/modules` declares `imports`, `exports` and `providers`; `controllers` is added by
 * resty's `@RootModule`. The record the module injector stores carries both, and neither package
 * exports a type describing the combination, so it is described here rather than cast at every use.
 */
export interface AIModuleRecord {
  imports?: Array<Function | IProvider>;
  exports?: Array<Function | IProvider>;
  providers?: Array<Function | IProvider>;
  controllers?: Array<Function | IProvider>;
}

/**
 * Metadata key `@AIConfiguration` publishes on the root module class.
 *
 * Read with `getMetadata`, which answers `undefined` when the class carries no configuration,
 * rather than `getClassMetadata`, which throws.
 */
export const AI_CONFIGURATION = "@typeix:ai:configuration";

/** Provider token of the {@link AiModelRegistry} of a booted application. */
export const AI_MODEL_REGISTRY = "@typeix:ai:modelRegistry";

/** Provider token of the {@link AiEngine} of a booted application. */
export const AI_ENGINE = "@typeix:ai:engine";

/** Provider token of the {@link AiUsageTracker} of a booted application. */
export const AI_USAGE = "@typeix:ai:usage";

/** Provider token of the scanned tool definitions, published as a value. */
export const AI_TOOLS = "@typeix:ai:tools";

/**
 * Injector key of the per request {@link AiRequestContext}.
 *
 * Set by the route wrapper before resty's interceptors run, so a handler, an interceptor or a tool
 * can reach the abort signal and the request without injecting http types.
 */
export const AI_CONTEXT = "@typeix:ai:context";

/** Injector key of the merged `@Chat` / `@Complete` options of the current route. */
export const AI_OPTIONS = "@typeix:ai:options";

/** Injector key of the per request tool scope. */
export const AI_SCOPE = "@typeix:ai:scope";

/** Prefix of the token every `@AiContext()` parameter resolves from. */
export const AI_CONTEXT_PARAM = "@typeix:ai:contextParam:";

/** Prefix of the token every `@AIModel()` parameter resolves from. */
export const AI_MODEL_PARAM = "@typeix:ai:model:";

/** Prefix of the token every `@Messages()` parameter resolves from. */
export const AI_MESSAGES_PARAM = "@typeix:ai:messages:";

/** Prefix of the token every `@Prompt()` parameter resolves from. */
export const AI_PROMPT_PARAM = "@typeix:ai:prompt:";

/**
 * Token resty-security publishes the resolved identity under.
 *
 * Duplicated on purpose: `@typeix/resty-ai` must not depend on `@typeix/resty-security`, and the
 * guard chain writes the value form under this exact string (`method.injector.set(IDENTITY, …)`) so
 * a handler can ask for it. Resolved defensively - an application without the security package
 * simply has no identity, and {@link AiRequestContext.identity} answers `undefined`.
 */
export const SECURITY_IDENTITY = "@typeix:security:identity";

/**
 * @since 9.6.0
 * @interface
 * @name AiCapabilities
 *
 * @description
 * What a provider family can actually do, used to warn at boot instead of failing at runtime.
 *
 * A provider behind an OpenAI compatible shim is not the same model as the first party one: tool
 * calling depends on how the server was started, and structured output is not guaranteed at all.
 * Declaring the gap here turns a silently ignored tool list into a boot diagnostic.
 */
export interface AiCapabilities {
  /** the model can call tools */
  tools?: boolean;
  /** the model supports `output: Output.object()` and friends */
  structuredOutput?: boolean;
  /** the model reports reasoning content */
  reasoning?: boolean;
  /** the model streams */
  streaming?: boolean;
}

/**
 * @since 9.6.0
 * @type
 * @name AiProviderType
 *
 * @description
 * The provider families `@AIConfiguration` understands.
 *
 * `vllm` and `ollama` are presets of `openai-compatible` - both servers speak the OpenAI wire
 * format - and `factory` hands the construction to the application, which is how a provider this
 * package has never heard of is supported without a release.
 */
export declare type AiProviderType =
  "openai" | "anthropic" | "google" | "openai-compatible" | "ollama" | "vllm" | "factory";

/**
 * @since 9.6.0
 * @interface
 * @name AiProviderDescriptor
 *
 * @description
 * One provider family declared on `@AIConfiguration`.
 */
export interface AiProviderDescriptor {
  /** namespace of the models of this descriptor, the part before the separator */
  name: string;
  /**
   * which SDK package builds it.
   *
   * A descriptor needs either this or `factory`, and there is no default: a `baseURL` alone does not
   * make it `"openai-compatible"`, it is refused at declaration time.
   */
  type?: AiProviderType;
  /** API key, falls back to the conventional environment variable of the family */
  apiKey?: string;
  /** endpoint of the family, filled in by the presets for `ollama` and `vllm` */
  baseURL?: string;
  /** extra request headers */
  headers?: Record<string, string>;
  /** ask an OpenAI compatible server for usage figures */
  includeUsage?: boolean;
  /** models this descriptor serves, informational and used by the boot diagnostics */
  models?: Array<string>;
  /** overrides of what the family can do, see {@link AiCapabilities} */
  capabilities?: AiCapabilities;
  /** retries for a failed call, `0` for a local server that should fail fast */
  maxRetries?: number;
  /** whole call timeout in ms */
  timeoutMs?: number;
  /** options forwarded to the SDK factory of the family */
  options?: Record<string, any>;
  /**
   * Build the provider instance yourself.
   *
   * Wins over `type`, and is the only way to reach a provider this package does not know - a
   * Bedrock or Vertex model, a gateway, a hand written `LanguageModel`.
   */
  factory?: () => any | Promise<any>;
}

/**
 * @since 9.6.0
 * @interface
 * @name AiLimits
 *
 * @description
 * Application wide defaults every route inherits.
 */
export interface AiLimits {
  /** maximum number of model steps, the SDK default is one */
  maxSteps?: number;
  /** maximum generated tokens per step */
  maxOutputTokens?: number;
  /** whole call timeout in ms */
  timeoutMs?: number;
  /** refuse a request body larger than this many bytes with 413 */
  maxBodyBytes?: number;
}

/**
 * @since 9.6.0
 * @interface
 * @name AIServerConfig
 *
 * @description
 * What `@AIConfiguration` declares on the root module, and what `pipeAI` may override.
 */
export interface AIServerConfig {
  /** the provider families of the application */
  providers?: Array<AiProviderDescriptor>;
  /** separator between the provider namespace and the model id, defaults to `":"` like the SDK */
  separator?: string;
  /** model id used when a route does not name one */
  default?: string;
  /** alias to model id, published through the SDK provider registry */
  aliases?: Record<string, string>;
  /** SDK middlewares wrapped around every model of every provider */
  middleware?: Array<any>;
  /** defaults inherited by every route */
  limits?: AiLimits;
  /**
   * Tool objects handed to the SDK as they are, next to the discovered ones.
   *
   * Keyed by the name the model calls them by, which is the shape a `ToolSet` already has - a
   * discovered `@AiTool` and a hand written `tool({...})` end up in the same object, and a route
   * that narrows its tools with `tools: [...]` narrows both.
   */
  tools?: Record<string, any>;
  /** wire format of a streamed response, `"ui"` sends `UIMessageChunk` parts, `"text"` raw deltas */
  stream?: "ui" | "text";
  /** replace a provider message with a correlation id once the response has started */
  errorMasking?: boolean;
  /** the message a masked error carries */
  maskedMessage?: string;
  /** turn boot diagnostics into errors */
  strict?: boolean;
}

/**
 * @since 9.6.0
 * @interface
 * @name AiChatOptions
 *
 * @description
 * The options of a `@Chat` or `@Complete` method.
 *
 * Every field is optional and falls back to `@AIConfiguration`, so a route only declares what it
 * changes. `model` is resolved through the registry, which means an alias or a preset name works
 * here exactly like a full `provider>model` id.
 */
export interface AiChatOptions {
  /** model id, an alias, or `"provider>model"` */
  model?: string;
  /** route path appended to the controller path, defaults to the method name */
  path?: string;
  /** system instructions */
  system?: string | Array<any>;
  /** names of the discovered tools this route may call, all of them when unset */
  tools?: Array<string>;
  /** sampling and generation settings forwarded to the SDK unchanged */
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
  maxSteps?: number;
  toolChoice?: any;
  stopSequences?: Array<string>;
  providerOptions?: Record<string, any>;
  /** override the wire format of this route */
  stream?: "ui" | "text";
  /** structured output specification of the SDK, `@Complete` only */
  output?: any;
}

/**
 * @since 9.6.0
 * @interface
 * @name AiRequestContext
 *
 * @description
 * What the wrapper publishes for one request.
 *
 * The abort signal is the one that matters: it is wired into the model call, so a client that
 * disconnects stops the generation instead of leaving a provider connection - and a tool loop -
 * running to completion.
 */
export interface AiRequestContext {
  /** the incoming request, http1 or http2 */
  request: any;
  /** the outgoing response */
  response: any;
  /** the injector of the request */
  injector: any;
  /** the resolved route */
  route: any;
  /** aborted when the client disconnects */
  abortSignal: AbortSignal;
  /** HTTP method of the route */
  readonly method: string;
  /** url of the route */
  readonly url: string;
  /**
   * The identity resty-security resolved for this request.
   *
   * A lazy read on purpose: the guard chain runs inside resty's interceptor chain, so the value is
   * not on the injector when the wrapper builds this context.
   */
  identity(): any;
}

/**
 * @since 9.6.0
 * @interface
 * @name AiToolDefinition
 *
 * @description
 * One `@AiTool` method, as the scanner found it.
 */
export interface AiToolDefinition {
  /** name the model calls the tool by */
  name: string;
  /** module that declares the toolset */
  module: Function;
  /** provider the toolset is registered under */
  provider: IProvider;
  /** class carrying the method */
  toolClass: Function;
  /** name of the method */
  method: string | symbol;
  /** description handed to the model */
  description?: string;
  /** zod or JSON schema of the input */
  inputSchema?: any;
  /** whether the tool needs an operator to approve the call */
  needsApproval?: boolean;
}

/**
 * @since 9.6.0
 * @interface
 * @name AiUsageRecord
 *
 * @description
 * One recorded model call.
 */
export interface AiUsageRecord {
  /** model id the call was made with */
  model: string;
  /** route the call came from, when it came from one */
  route?: string;
  /** provider namespace of the model */
  provider?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  /** ms the call took */
  durationMs?: number;
  /** when the call finished */
  at: number;
}

/**
 * @since 9.6.0
 * @interface
 * @name AiDiagnostic
 *
 * @description
 * A boot time finding, the shape `@typeix/resty-graphql` reports schema problems with.
 */
export interface AiDiagnostic {
  message: string;
  level: "warn" | "error";
}