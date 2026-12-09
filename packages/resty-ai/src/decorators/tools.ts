import {createClassDecorator, createMethodDecorator} from "@typeix/metadata";

/**
 * @since 9.6.0
 * @interface
 * @name AiToolsetOptions
 *
 * @description
 * Options of a toolset class.
 */
export interface AiToolsetOptions {
  /** prefix every tool name of the class with it, `"."` by convention */
  prefix?: string;
}

/**
 * @since 9.6.0
 * @interface
 * @name AiToolOptions
 *
 * @description
 * Options of one tool method.
 */
export interface AiToolOptions {
  /** name the model calls the tool by, defaults to the method name prefixed by the toolset prefix */
  name?: string;
  /** what the tool does, in the words the model should read */
  description?: string;
  /** zod schema or JSON schema of the input */
  inputSchema?: any;
  /**
   * Ask for an operator to approve the call.
   *
   * Mapped onto the SDK tool approval setting, which surfaces as a `tool-approval-request` part the
   * client answers with a `tool-approval-response` message - a real round trip, not a convention.
   */
  needsApproval?: boolean;
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name AiToolset
 *
 * @description
 * Mark a provider class as a source of tools.
 *
 * The class is discovered from the module providers and controllers by `pipeAI`, and one instance
 * is built **per request** from a child injector - exactly like a request scoped graphql resolver -
 * so `@Inject()` dependencies, the request and the response all work inside a tool.
 *
 * A class carrying `@AiTool` methods is discovered even without this decorator; the decorator is
 * what makes the intent readable and carries the name prefix.
 *
 * @param options name prefix of the tools of the class
 * @returns `ClassDecorator`
 *
 * @example
 * \@AiToolset({prefix: "order."})
 * class OrderTools {
 *   \@Inject() private readonly orders: OrdersService;
 *
 *   \@AiTool({description: "Look up an order", inputSchema: z.object({id: z.string()})})
 *   async find(input: {id: string}) {
 *     return this.orders.find(input.id);
 *   }
 * }
 */
export function AiToolset(options: AiToolsetOptions = {}): ClassDecorator {
  return createClassDecorator(AiToolset, {...options});
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name AiTool
 *
 * @description
 * Expose one method of a toolset as a tool the model may call.
 *
 * The method receives the **validated input object** as its single argument - the shape `inputSchema`
 * describes - and whatever it returns becomes the tool result. A throw is not fatal: the SDK turns
 * it into a `tool-error` part and the model gets a round trip to react to it.
 *
 * @param options name, description, input schema and approval
 * @returns `MethodDecorator`
 */
export function AiTool(options: AiToolOptions = {}): MethodDecorator {
  return createMethodDecorator(AiTool, {...options});
}
