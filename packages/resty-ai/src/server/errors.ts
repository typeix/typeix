import {RouterError} from "@typeix/router";
import {randomUUID} from "crypto";

/**
 * The message a masked failure carries.
 */
export const MASKED_MESSAGE = "The request could not be completed.";

/**
 * @since 9.6.0
 * @interface
 * @name AiErrorReport
 *
 * @description
 * How one failure is reported: a status, a message the client may see, and an id that ties the
 * response back to the line in the log that explains it.
 */
export interface AiErrorReport {
  status: number;
  message: string;
  correlationId: string;
}

/**
 * @since 9.6.0
 * @function
 * @name reportError
 *
 * @description
 * Turn a thrown value into a status and a client safe message.
 *
 * A `RouterError` keeps its own status and message: those are written by the framework for a
 * developer to read, and hiding them behind a correlation id would make a 400 impossible to debug.
 * Anything else - a provider failure, a bug in a tool - is a 5xx, and when masking is on its message
 * is replaced. The correlation id is logged with the real error either way, so the operator can
 * still find it.
 *
 * @param error the thrown value
 * @param options masking settings and the logger
 * @returns the report
 */
export function reportError(
  error: unknown,
  options: {masking?: boolean; maskedMessage?: string; route?: string; logger?: any} = {}
): AiErrorReport {
  const correlationId = randomUUID().slice(0, 8);
  const status = statusOf(error);
  const own = error instanceof RouterError;
  const message = options.masking === true && !own
    ? (options.maskedMessage ?? MASKED_MESSAGE)
    : messageOf(error);
  const detail = error instanceof Error ? error.stack ?? error.message : String(error);
  const logged = `[resty-ai] ${options.route ?? "request"} failed (${correlationId}): ${detail}`;
  if (options.logger !== undefined) {
    options.logger.error(logged);
  }
  return {status, message, correlationId};
}

/**
 * @since 9.6.0
 * @function
 * @name statusOf
 *
 * @description
 * The status a thrown value asks for.
 *
 * @param error the thrown value
 */
export function statusOf(error: unknown): number {
  if (error instanceof RouterError) {
    return error.getCode();
  }
  const declared = (error as any)?.statusCode;
  if (typeof declared === "number" && declared >= 400 && declared <= 599) {
    return declared;
  }
  return 500;
}

/**
 * A message for a thrown value
 * @param error the failure
 */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
