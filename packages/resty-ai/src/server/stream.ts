import {isFunction} from "@typeix/utils";
import {messageOf} from "./errors";

/**
 * @since 9.6.0
 * @interface
 * @name AiPipeOptions
 *
 * @description
 * How a stream is written to the response.
 */
export interface AiPipeOptions {
  /** `"ui"` sends `UIMessageChunk` parts, `"text"` sends raw deltas */
  mode: "ui" | "text";
  /** replace a provider message with a fixed one */
  masking?: boolean;
  /** the message a masked error carries */
  maskedMessage?: string;
  /** called with the real error, for the log */
  onError?: (error: unknown) => void;
}

/**
 * @since 9.6.0
 * @function
 * @name isStreamResult
 *
 * @description
 * Whether a handler returned something that has to be streamed rather than serialised.
 *
 * Duck typed on purpose: an `AIStreamTextResult` is recognised by `toUIMessageStream`, and a bare
 * async iterable of UI message chunks by its iterator. Checking `instanceof` against the SDK would
 * tie the package to one copy of `ai` being loaded, and a handler returning an ordinary object -
 * the `@Complete` case - must never be mistaken for a stream.
 *
 * @param value what the handler returned
 */
export function isStreamResult(value: any): boolean {
  if (value === null || typeof value !== "object") {
    return false;
  }
  if (isFunction(value.toUIMessageStream)) {
    return true;
  }
  return isFunction(value[Symbol.asyncIterator]);
}

/**
 * @since 9.6.0
 * @function
 * @name pipeStream
 *
 * @description
 * Write a model call to the response.
 *
 * The response is written here and never by the router: resty serialises a returned value, and a
 * stream is not a value. Once this has run the response is ended, and every branch of the router's
 * write is guarded by `!response.writableEnded`, so nothing is written twice.
 *
 * An error that arrives after the first chunk cannot become a status code any more - the headers are
 * gone - so it is reported in band, through the `onError` of the UI message stream, which is also
 * where masking happens.
 *
 * @param sdk the `ai` package
 * @param result the stream result, or an async iterable of UI message chunks
 * @param response the node response
 * @param options the wire format and the masking settings
 */
export async function pipeStream(sdk: any, result: any, response: any, options: AiPipeOptions): Promise<void> {
  const report = (error: unknown): string => {
    options.onError?.(error);
    return options.masking === true ? (options.maskedMessage ?? "The response was interrupted.") : messageOf(error);
  };
  if (isFunction(result?.toUIMessageStream)) {
    if (options.mode === "text") {
      await sdk.pipeTextStreamToResponse({response, stream: result.textStream});
      return;
    }
    await sdk.pipeUIMessageStreamToResponse({response, stream: result.toUIMessageStream({onError: report})});
    return;
  }
  if (options.mode === "text") {
    throw new Error(
      "@typeix/resty-ai: a handler returned UI message chunks, which cannot be sent as a text stream - " +
      "return an SDK stream result or set the route to the \"ui\" wire format"
    );
  }
  await sdk.pipeUIMessageStreamToResponse({response, stream: chunkStream(result)});
}

/**
 * @since 9.6.0
 * @function
 * @name chunkStream
 *
 * @description
 * Wrap an async iterable of UI message chunks as a readable stream.
 *
 * The SDK pipes a `ReadableStream`, while a handler is free to return any async iterable - the
 * shape `createUIMessageStream` produces is an async iterable, and so is a hand written generator.
 *
 * @param iterable the chunks
 */
export function chunkStream(iterable: AsyncIterable<any>): ReadableStream {
  return new ReadableStream({
    async start(controller): Promise<void> {
      try {
        for await (const chunk of iterable) {
          controller.enqueue(chunk);
        }
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    }
  });
}
