import {AiToolDefinition} from "../interfaces";
import {AiToolScope} from "../session/scope";

/**
 * @since 9.6.0
 * @interface
 * @name AiToolSetOptions
 *
 * @description
 * What {@link buildToolSet} needs to turn scanned tools into SDK tools.
 */
export interface AiToolSetOptions {
  /** the scanned tools */
  definitions: Array<AiToolDefinition>;
  /** the per request scope the toolset instances are built from */
  scope: AiToolScope;
  /** the names this route may call, every tool when unset */
  only?: Array<string>;
}

/**
 * @since 9.6.0
 * @function
 * @name buildToolSet
 *
 * @description
 * Turn the scanned `@AiTool` methods into the tool set the SDK expects.
 *
 * The `execute` closure resolves the toolset instance from the request scope, which is what makes a
 * tool a dependency injected object: `@Inject()` dependencies, the request and the response all
 * work inside it, and the instance is per request rather than shared between callers.
 *
 * The method receives the validated input object and the SDK execution options - `toolCallId`,
 * `abortSignal`, `messages` - so a long running tool can still be cancelled when the client
 * disconnects.
 *
 * @param sdk the `ai` package
 * @param options the tools and the scope
 * @returns a tool set, or `undefined` when the route has no tool to call
 */
export function buildToolSet(sdk: any, options: AiToolSetOptions): Record<string, any> | undefined {
  const enabled = options.only;
  const definitions = enabled === undefined
    ? options.definitions
    : options.definitions.filter(item => enabled.indexOf(item.name) !== -1);
  if (definitions.length === 0) {
    return undefined;
  }
  const tools: Record<string, any> = {};
  for (const definition of definitions) {
    tools[definition.name] = sdk.tool({
      description: definition.description,
      inputSchema: definition.inputSchema,
      execute: async (input: any, execution: any): Promise<any> => {
        let span: any;
        try {
          const telemetry: any = options.scope.telemetry?.();
          span = telemetry?.startSpan?.(`tool ${definition.name}`, {
            kind: "internal",
            attributes: {
              "gen_ai.tool.name": definition.name,
              "typeix.tool": definition.name
            }
          });
        } catch {
          span = undefined;
        }
        try {
          const {instance} = await options.scope.instanceOf(definition);
          const result = await instance[definition.method](input, execution);
          try {
            span?.setStatus?.({code: "ok"});
          } catch {
            /** ignore telemetry failures */
          }
          return result;
        } catch (error) {
          try {
            span?.recordException?.(error);
            span?.setStatus?.({code: "error", message: error instanceof Error ? error.message : String(error)});
          } catch {
            /** ignore telemetry failures */
          }
          throw error;
        } finally {
          try {
            span?.end?.();
          } catch {
            /** ignore telemetry failures */
          }
        }
      }
    });
  }
  return tools;
}

/**
 * @since 9.6.0
 * @function
 * @name filterTools
 *
 * @description
 * The hand written tools of a route.
 *
 * `@AIConfiguration({tools})` carries SDK tool objects next to the discovered ones. They are merged
 * into the same set, so a route that narrows its tools with `tools: ["order.find"]` narrows those
 * as well - an allowlist that quietly let a configured tool through would be no allowlist.
 *
 * @param tools the configured tool set
 * @param only the names this route may call, every tool when unset
 * @returns the configured tools of this route
 */
export function filterTools(tools: Record<string, any> | undefined, only?: Array<string>): Record<string, any> {
  const result: Record<string, any> = {};
  if (tools === undefined) {
    return result;
  }
  for (const name of Object.keys(tools)) {
    if (only === undefined || only.indexOf(name) !== -1) {
      result[name] = tools[name];
    }
  }
  return result;
}

/**
 * @since 9.6.0
 * @function
 * @name toolApprovalOf
 *
 * @description
 * The approval settings of the tools a route may call.
 *
 * `needsApproval` is a property of the tool, but the SDK reads approval from the call, so the map is
 * built here and merged into the generation call. A tool marked for approval surfaces as a
 * `tool-approval-request` part the client answers with a `tool-approval-response` message.
 *
 * @param definitions every scanned tool
 * @param only the names this route may call
 * @returns a map of tool name to `"user-approval"`, empty when nothing needs approval
 */
export function toolApprovalOf(
  definitions: Array<AiToolDefinition>,
  only?: Array<string>
): Record<string, string> {
  const enabled = only === undefined ? definitions : definitions.filter(item => only.indexOf(item.name) !== -1);
  const approval: Record<string, string> = {};
  for (const definition of enabled) {
    if (definition.needsApproval === true) {
      approval[definition.name] = "user-approval";
    }
  }
  return approval;
}
