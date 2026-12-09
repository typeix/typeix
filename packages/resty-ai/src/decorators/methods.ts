import {createMethodDecorator} from "@typeix/metadata";
import {AiChatOptions} from "../interfaces";

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name Chat
 *
 * @description
 * Declare a streaming AI endpoint.
 *
 * The method may return nothing at all: the route wrapper then builds the model call from the
 * decorator options, the `@Messages()` / `@Prompt()` parameters and the published registry, and
 * pipes the result. Returning an SDK stream result - or an async iterable of UI message chunks -
 * hands the wrapper something to pipe instead, which is the way out for `prepareStep`,
 * `stopWhen` or a model chosen at runtime.
 *
 * Either way the response is written by the wrapper, never by the router: once the first chunk is
 * flushed the status can no longer change, so an error that arrives mid stream is reported in
 * band instead of as a JSON body.
 *
 * @param options model, system instructions and generation settings
 * @returns `MethodDecorator`
 *
 * @example
 * \@Chat({model: "fast", tools: ["order.find"]})
 * async support(\@Messages() messages: Array<any>): Promise<void> {}
 *
 * @example
 * \@Chat({model: "claude>claude-sonnet-4-5"})
 * async triage(\@Messages() messages: Array<any>, \@AiContext() ctx: AiRequestContext) {
 *   return this.ai.stream({messages, abortSignal: ctx.abortSignal});
 * }
 */
export function Chat(options: AiChatOptions = {}): MethodDecorator {
  return createMethodDecorator(Chat, {...options});
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name Complete
 *
 * @description
 * Declare a buffered AI endpoint.
 *
 * The return value travels back through the router like any other resty handler result, so it is
 * serialised, logged and covered by the error pipeline of the framework. Use it when the caller
 * wants one JSON document rather than a stream - a classification, an extraction, a summary.
 *
 * @param options model, output specification and generation settings
 * @returns `MethodDecorator`
 *
 * @example
 * \@Complete({model: "local", output: Output.object({schema: TicketSummary})})
 * async summarize(\@Body({type: TranscriptDto}) transcript: TranscriptDto): Promise<any> {}
 */
export function Complete(options: AiChatOptions = {}): MethodDecorator {
  return createMethodDecorator(Complete, {...options});
}

/**
 * The method decorators `pipeAI` registers a route for, in the order they are scanned.
 *
 * Kept next to the decorators rather than in the scanner so a new shape is added in one place.
 */
export const AI_METHOD_DECORATORS: Array<{decorator: Function; kind: "chat" | "complete"}> = [
  {decorator: Chat, kind: "chat"},
  {decorator: Complete, kind: "complete"}
];
