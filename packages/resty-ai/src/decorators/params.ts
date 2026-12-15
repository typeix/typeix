import {createParameterDecorator} from "@typeix/metadata";
import {Body} from "@typeix/resty";
import {isArray, isObject, isString} from "@typeix/utils";
import {AI_CONTEXT_PARAM, AI_MESSAGES_PARAM, AI_MODEL_PARAM, AI_PROMPT_PARAM} from "../interfaces";

/**
 * @since 9.6.0
 * @interface
 * @name AiParamOptions
 *
 * @description
 * Options shared by the payload parameters.
 */
export interface AiParamOptions {
  /**
   * Reject an empty body with 400.
   *
   * On by default for `@Messages()` and `@Prompt()`: a chat endpoint with no payload has nothing
   * to answer, and saying so as a 400 beats sending an empty prompt to the model.
   */
  required?: boolean;
  /** refuse a payload larger than this many bytes with 400 */
  limit?: number;
  /** accepted content types, anything else is a 415 */
  contentType?: Array<string>;
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name Messages
 *
 * @description
 * Deliver the conversation of the request to a handler parameter.
 *
 * Implemented on top of resty's own `@Body()` through its `transform` option, which is what makes
 * the ordering right: the payload is read **after** every global, controller and method
 * interceptor has run, so a request an authenticator refuses is never buffered, and a malformed
 * payload comes back as a 400 from the framework rather than as an exception inside the handler.
 *
 * The accepted envelope is a bare array of messages, or an object carrying them under `messages`.
 * UI messages (`useChat` shape, with `parts`) are accepted as they are and converted to model
 * messages when the call is built.
 *
 * @param options required, limit and content type of the payload
 * @returns `ParameterDecorator`
 *
 * @example
 * \@Chat({model: "fast"})
 * async support(\@Messages() messages: Array<any>): Promise<void> {}
 *
 * @example
 * \@Chat()
 * async support(\@Messages({limit: 32 * 1024}) messages: Array<any>): Promise<void> {}
 */
export function Messages(options: AiParamOptions = {}): ParameterDecorator {
  return (target: Object, propertyKey: string | symbol | undefined, parameterIndex: number): void => {
    createParameterDecorator(Body, {
      token: `${AI_MESSAGES_PARAM}${String(propertyKey)}:${parameterIndex}`,
      options: {
        required: options.required !== false,
        limit: options.limit,
        contentType: options.contentType,
        transform: (raw: Buffer): Array<any> => extractMessages(raw)
      }
    })(target, propertyKey, parameterIndex);
  };
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name Prompt
 *
 * @description
 * Deliver a single prompt string to a handler parameter.
 *
 * Reads `prompt` when the payload carries one, and otherwise the text of the last user message -
 * which is what a caller sending a bare `{"content": "..."}` or a `useChat` transcript means.
 *
 * @param options required, limit and content type of the payload
 * @returns `ParameterDecorator`
 *
 * @example
 * \@Complete({model: "local"})
 * async classify(\@Prompt() prompt: string): Promise<any> {}
 */
export function Prompt(options: AiParamOptions = {}): ParameterDecorator {
  return (target: Object, propertyKey: string | symbol | undefined, parameterIndex: number): void => {
    createParameterDecorator(Body, {
      token: `${AI_PROMPT_PARAM}${String(propertyKey)}:${parameterIndex}`,
      options: {
        required: options.required !== false,
        limit: options.limit,
        contentType: options.contentType,
        transform: (raw: Buffer): string => extractPrompt(raw)
      }
    })(target, propertyKey, parameterIndex);
  };
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name AIModel
 *
 * @description
 * Deliver a language model to a handler parameter.
 *
 * The instance is resolved from the registry at boot and published on the request injector under a
 * per parameter token, the mechanism `@PathParam()` and `@Body()` already rely on - so the model
 * arrives without the handler knowing anything about providers.
 *
 * @param id model id, an alias, or `"provider>model"`; falls back to the `@Chat` option
 * @returns `ParameterDecorator`
 *
 * @example
 * \@Chat()
 * async support(\@AIModel("fast") model: any, \@Messages() messages: Array<any>) {
 *   return this.ai.stream({model, messages});
 * }
 */
export function AIModel(id?: string): ParameterDecorator {
  return (target: Object, propertyKey: string | symbol | undefined, parameterIndex: number): void => {
    createParameterDecorator(AIModel, {
      token: `${AI_MODEL_PARAM}${String(propertyKey)}:${parameterIndex}`,
      id
    })(target, propertyKey, parameterIndex);
  };
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name AiContext
 *
 * @description
 * Deliver the request context to a handler parameter.
 *
 * Carries the abort signal that stops the generation when the client disconnects, the injector of
 * the request, and a lazy read of the identity `@typeix/resty-security` resolved.
 *
 * @returns `ParameterDecorator`
 *
 * @example
 * \@Chat({model: "fast"})
 * async support(\@Messages() messages: Array<any>, \@AiContext() ctx: AiRequestContext) {
 *   return this.ai.stream({messages, abortSignal: ctx.abortSignal});
 * }
 */
export function AiContext(): ParameterDecorator {
  return (target: Object, propertyKey: string | symbol | undefined, parameterIndex: number): void => {
    createParameterDecorator(AiContext, {
      token: `${AI_CONTEXT_PARAM}${String(propertyKey)}:${parameterIndex}`
    })(target, propertyKey, parameterIndex);
  };
}

/**
 * Parse the payload, turning a syntax error into a message the 400 can carry.
 * @param raw the body bytes
 */
function parsePayload(raw: Buffer): any {
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch (error) {
    throw new Error(`payload is not valid JSON: ${messageOf(error)}`);
  }
}

/**
 * The message list of a payload, be it a bare array or an object carrying one.
 * @param raw the body bytes
 */
function extractMessages(raw: Buffer): Array<any> {
  const payload = parsePayload(raw);
  const list = isArray(payload) ? payload : isObject(payload) ? payload.messages : undefined;
  if (!isArray(list)) {
    throw new Error("the payload must be an array of messages or an object with a \"messages\" array");
  }
  for (const message of list) {
    if (!isObject(message) || !isString(message.role)) {
      throw new Error("every message must be an object carrying a role");
    }
  }
  return list;
}

/**
 * The prompt of a payload: an explicit `prompt`, the payload itself when it is a string, or the
 * text of the last user message.
 * @param raw the body bytes
 */
function extractPrompt(raw: Buffer): string {
  const payload = parsePayload(raw);
  if (isString(payload)) {
    return payload;
  }
  if (isObject(payload) && isString(payload.prompt)) {
    return payload.prompt;
  }
  const list = isArray(payload) ? payload : isObject(payload) ? payload.messages : undefined;
  if (isArray(list)) {
    for (let index = list.length - 1; index >= 0; index--) {
      const message = list[index];
      if (isObject(message) && message.role === "user") {
        const text = textOf(message);
        if (text !== "") {
          return text;
        }
      }
    }
  }
  throw new Error("the payload must carry a \"prompt\" string or a user message with text");
}

/**
 * The text of one message, across the content and UI message part shapes.
 * @param message the message
 */
function textOf(message: any): string {
  if (isString(message.content)) {
    return message.content;
  }
  const parts = isArray(message.content) ? message.content : isArray(message.parts) ? message.parts : [];
  return parts
    .filter((part: any) => isObject(part) && part.type === "text" && isString(part.text))
    .map((part: any) => part.text)
    .join("");
}

/**
 * A message for a thrown value
 * @param error the failure
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
