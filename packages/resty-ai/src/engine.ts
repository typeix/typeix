import {isFunction} from "@typeix/utils";
import {aiSdk} from "./helpers/sdk";
import {AIServerConfig, AiToolDefinition} from "./interfaces";
import {AiModelRegistry} from "./models/registry";
import {AiToolScope} from "./session/scope";
import {AiUsageTracker} from "./session/usage";
import {buildToolSet, filterTools, toolApprovalOf} from "./tools/toolset";

/**
 * @since 9.6.0
 * @interface
 * @name AiStreamInput
 *
 * @description
 * What {@link AiEngine.stream} and {@link AiEngine.generate} accept.
 *
 * Everything the SDK takes is allowed through - the index signature is deliberate, because a
 * wrapper that has to be updated every time the SDK adds a setting is a wrapper that gets left
 * behind. The keys named here are the ones the package fills in itself: the model is resolved
 * through the registry, the messages are converted, the tools are built from the request scope, and
 * `system` is mapped onto the SDK's `instructions`.
 */
export interface AiStreamInput {
  /** a model id, an alias, or a model instance */
  model?: any;
  /** UI messages or model messages */
  messages?: Array<any>;
  /** a single prompt, the alternative to `messages` */
  prompt?: string;
  /** system instructions, mapped onto the SDK `instructions` setting */
  system?: any;
  /** the request scope the tools of this call are built from */
  scope?: AiToolScope;
  /** the tool names this call may use */
  only?: Array<string>;
  /** the route the call belongs to, recorded with the usage */
  route?: string;
  [key: string]: any;
}

/**
 * @since 9.6.0
 * @class
 * @name AiEngine
 *
 * @description
 * The programmatic entry point: build and run a model call.
 *
 * A route does not need it - a `@Chat` method that returns nothing gets its call built by the route
 * wrapper - but anything outside a route does: a scheduled job, a service that classifies a row, a
 * controller that picks the model at runtime. Published on the shared injector under `AI_ENGINE` by
 * `@AIConfiguration`, so it takes `@Inject()` from any module like any other service.
 *
 * The engine holds no request state. Everything per request arrives in the input, which is what
 * makes one instance safe for every concurrent caller.
 */
export class AiEngine {
  private readonly sdk: any = aiSdk();

  constructor(
    private readonly registry: AiModelRegistry,
    private readonly tools: Array<AiToolDefinition>,
    private readonly usage: AiUsageTracker,
    private readonly config: AIServerConfig
  ) {
  }

  /**
   * Run a streaming call.
   *
   * @param input the call, see {@link AiStreamInput}
   * @returns the SDK stream result, which a route pipes or a caller consumes as it likes
   */
  async stream(input: AiStreamInput = {}): Promise<any> {
    return this.sdk.streamText(await this.settings(input));
  }

  /**
   * Run a buffered call.
   *
   * @param input the call, see {@link AiStreamInput}
   * @returns the SDK generate result
   */
  async generate(input: AiStreamInput = {}): Promise<any> {
    return this.sdk.generateText(await this.settings(input));
  }

  /**
   * The tool set of a request scope.
   *
   * @param scope the scope the tool instances are built from
   * @param only the tool names to include, every tool when unset
   */
  toolSet(scope: AiToolScope, only?: Array<string>): Record<string, any> | undefined {
    const discovered = buildToolSet(this.sdk, {definitions: this.tools, scope, only});
    const tools = {...(discovered ?? {}), ...filterTools(this.config.tools, only)};
    return Object.keys(tools).length > 0 ? tools : undefined;
  }

  /**
   * Merge the configured defaults into one call.
   *
   * @param input what the caller asked for
   * @returns the settings handed to the SDK
   */
  private async settings(input: AiStreamInput): Promise<Record<string, any>> {
    const {scope, only, route, model, messages, system, prompt, ...rest} = input;
    const settings: Record<string, any> = {...rest};
    const requested = typeof model === "string" ? model : undefined;
    settings.model = requested !== undefined
      ? this.registry.languageModel(requested)
      : model ?? this.registry.languageModel();
    if (messages !== undefined) {
      settings.messages = await this.toModelMessages(messages);
    }
    if (prompt !== undefined) {
      settings.prompt = prompt;
    }
    if (system !== undefined) {
      /** the SDK renamed `system` to `instructions`; both are still read, one is the future */
      settings.instructions = system;
    }
    if (scope !== undefined) {
      const set = buildToolSet(this.sdk, {definitions: this.tools, scope, only});
      const tools = {...(set ?? {}), ...filterTools(this.config.tools, only)};
      if (Object.keys(tools).length > 0) {
        settings.tools = tools;
      }
      const approval = toolApprovalOf(this.tools, only);
      if (Object.keys(approval).length > 0 && settings.toolApproval === undefined) {
        settings.toolApproval = approval;
      }
    } else {
      const configured = filterTools(this.config.tools, only);
      if (Object.keys(configured).length > 0) {
        settings.tools = configured;
      }
    }
    this.applyLimits(settings, requested);
    settings.onEnd = this.reporter(route, requested, settings.onEnd);
    return settings;
  }

  /**
   * Apply the configured limits and the settings of the provider family.
   *
   * `maxSteps` is not an SDK setting: the number of model steps is a stop condition, so it becomes
   * `stopWhen: isStepCount(n)`. A local provider carries its own retry and timeout defaults, because
   * a retry storm against a server that is down is worse than one clear error.
   *
   * @param settings the call being built
   * @param requested the model id as declared, when it was a string
   */
  private applyLimits(settings: Record<string, any>, requested?: string): void {
    const limits = this.config.limits ?? {};
    const steps = settings.maxSteps ?? limits.maxSteps;
    if (steps !== undefined) {
      settings.stopWhen = this.sdk.isStepCount(steps);
      delete settings.maxSteps;
    }
    if (settings.maxOutputTokens === undefined && limits.maxOutputTokens !== undefined) {
      settings.maxOutputTokens = limits.maxOutputTokens;
    }
    if (settings.timeout === undefined && limits.timeoutMs !== undefined) {
      settings.timeout = limits.timeoutMs;
    }
    const descriptor = requested !== undefined ? this.registry.descriptorOf(requested) : undefined;
    if (descriptor?.maxRetries !== undefined && settings.maxRetries === undefined) {
      settings.maxRetries = descriptor.maxRetries;
    }
    if (descriptor?.timeoutMs !== undefined && settings.timeout === undefined) {
      settings.timeout = descriptor.timeoutMs;
    }
  }

  /**
   * Record what a call cost, and still run the caller's own callback.
   *
   * @param route the route the call belongs to
   * @param model the model id, when it was named as one
   * @param user the callback the caller passed
   */
  private reporter(route: string | undefined, model: string | undefined, user?: any): (event: any) => void {
    const started = Date.now();
    return (event: any): void => {
      const usage = event?.totalUsage ?? event?.usage ?? {};
      const inputTokens = usage.inputTokens;
      const outputTokens = usage.outputTokens;
      this.usage.record({
        model: model ?? "unknown",
        route,
        at: Date.now(),
        durationMs: Date.now() - started,
        inputTokens,
        outputTokens,
        totalTokens: usage.totalTokens ?? (inputTokens ?? 0) + (outputTokens ?? 0)
      });
      if (isFunction(user)) {
        user(event);
      }
    };
  }

  /**
   * Convert UI messages when the payload carries them.
   *
   * A `useChat` transcript has `parts` rather than `content`, and the SDK wants model messages. A
   * caller that already sends model messages is left alone - converting those would be a no-op with
   * a cost.
   *
   * @param messages the messages of the request
   */
  private async toModelMessages(messages: Array<any>): Promise<Array<any>> {
    const ui = messages.some(item => item !== null && typeof item === "object" && Array.isArray(item.parts));
    return ui === true ? await this.sdk.convertToModelMessages(messages) : messages;
  }
}