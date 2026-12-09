import {AiCapabilities, AiDiagnostic, AiProviderDescriptor, AiProviderType} from "../interfaces";

/**
 * What each family can do out of the box.
 *
 * The first party providers are complete. A provider behind an OpenAI compatible shim is not: tool
 * calling depends on how the server was started - vLLM needs a tool choice flag and a tool call
 * parser, and Ollama's `/v1` surface is a subset of its native API - and structured output is not
 * guaranteed at all. Declaring that here is what turns a silently ignored tool list into a boot
 * diagnostic instead of a model that answers as if it had no hands.
 */
export const DEFAULT_CAPABILITIES: Record<AiProviderType, AiCapabilities> = {
  openai: {tools: true, structuredOutput: true, reasoning: true, streaming: true},
  anthropic: {tools: true, structuredOutput: true, reasoning: true, streaming: true},
  google: {tools: true, structuredOutput: true, reasoning: true, streaming: true},
  "openai-compatible": {tools: true, structuredOutput: false, reasoning: false, streaming: true},
  ollama: {tools: true, structuredOutput: false, reasoning: false, streaming: true},
  vllm: {tools: true, structuredOutput: false, reasoning: false, streaming: true},
  factory: {tools: true, structuredOutput: true, reasoning: true, streaming: true}
};

/**
 * The capabilities of one descriptor: family default, then preset, then what the application said.
 *
 * @param descriptor the descriptor, already passed through `withDefaults`
 * @returns the effective capabilities
 */
export function capabilitiesOf(descriptor: AiProviderDescriptor): AiCapabilities {
  const type: AiProviderType = descriptor.type ?? "factory";
  return {...DEFAULT_CAPABILITIES[type], ...(descriptor.capabilities ?? {})};
}

/**
 * @since 9.6.0
 * @interface
 * @name AiRouteCheck
 *
 * @description
 * One declared route, as the capability check sees it.
 */
export interface AiRouteCheck {
  /** how the route is logged, `"POST /agent/support"` */
  route: string;
  /** `"chat"` or `"complete"` */
  kind: "chat" | "complete";
  /** the model id the route resolves to */
  model?: string;
  /** tools the route declares */
  tools?: Array<string>;
  /** whether the route asks for structured output */
  output?: boolean;
}

/**
 * Cross check every declared route against what its model can do.
 *
 * Run once at boot, through the `Logger`, the way `pipeGraphQL` reports schema diagnostics. A
 * `strict` configuration promotes the findings to errors, because an application that ships to
 * production would rather not boot than discover in traffic that a tool never reached the model.
 *
 * @param routes the declared routes
 * @param capabilitiesOfModel resolves the capabilities of a model id
 * @param strict promote warnings to errors
 * @returns the diagnostics, empty when everything lines up
 */
export function verifyRouteCapabilities(
  routes: Array<AiRouteCheck>,
  capabilitiesOfModel: (model: string) => AiCapabilities | undefined,
  strict: boolean
): Array<AiDiagnostic> {
  const diagnostics: Array<AiDiagnostic> = [];
  const level: AiDiagnostic["level"] = strict === true ? "error" : "warn";
  for (const route of routes) {
    const capabilities = route.model !== undefined ? capabilitiesOfModel(route.model) : undefined;
    if (capabilities === undefined) {
      continue;
    }
    const fail = (problem: string): void => {
      diagnostics.push({message: `${route.route} targets "${route.model}" which ${problem}`, level});
    };
    if (route.tools !== undefined && route.tools.length > 0 && capabilities.tools !== true) {
      fail(`declares no tool support, the tools [${route.tools.join(", ")}] will not be reachable by the model`);
    }
    if (route.output === true && capabilities.structuredOutput !== true) {
      fail("declares no structured output support, the output specification will not be enforced");
    }
    if (route.kind === "chat" && capabilities.streaming === false) {
      fail("declares no streaming support");
    }
  }
  return diagnostics;
}
