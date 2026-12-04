import {GraphQLError} from "graphql";
import {isDefined, isString} from "@typeix/utils";

/**
 * @since 9.0.0
 * @interface
 * @name ErrorFormatOptions
 *
 * @description
 * Response error formatting options
 */
export interface ErrorFormatOptions {
  /**
   * Replace resolver error messages with `maskedMessage`, defaults to false.
   *
   * A resolver error is any error carrying a `path`, which means execution reached a
   * resolver. Parse and validation errors are client input errors and keep their message
   * either way.
   */
  maskErrors?: boolean;
  /** message used when masking, defaults to "Internal server error" */
  maskedMessage?: string;
  /**
   * Keep `extensions` on masked errors, defaults to false.
   *
   * Extensions regularly carry database or upstream payloads, so they are dropped unless
   * asked for explicitly.
   */
  includeExtensions?: boolean;
  /**
   * Called for every formatted error before masking, use it to log the real cause.
   *
   * Masking without logging loses the information entirely.
   */
  onError?: (error: GraphQLError, info: {masked: boolean}) => void;
}

/**
 * Is an error produced by resolver execution rather than by parsing or validation
 * @param error
 */
export function isExecutionError(error: GraphQLError): boolean {
  return isDefined(error.path) || isDefined(error.originalError);
}

/**
 * Format an error for the response.
 *
 * GraphQLError serializes itself, plain values are wrapped.
 *
 * @param error
 * @param options
 */
export function formatError(error: any, options: ErrorFormatOptions = {}): any {
  if (!(error instanceof GraphQLError)) {
    const message = isString(error?.message) ? error.message : String(error);
    return {message};
  }
  const execution = isExecutionError(error);
  const masked = options.maskErrors === true && execution;
  options.onError?.(error, {masked});
  const formatted: Record<string, any> = error.toJSON() as Record<string, any>;
  if (masked) {
    formatted.message = isString(options.maskedMessage) ?
      options.maskedMessage :
      "Internal server error";
    if (options.includeExtensions !== true) {
      delete formatted.extensions;
    }
  }
  return formatted;
}

/**
 * Format every error of an execution result
 * @param errors
 * @param options
 */
export function formatErrors(errors: ReadonlyArray<any>, options: ErrorFormatOptions = {}): Array<any> {
  return errors.map(error => formatError(error, options));
}

/**
 * Pick formatting options out of a handler config, keeping `formatError` usable alone
 * @param config
 */
export function errorOptionsOf(config: Partial<ErrorFormatOptions>): ErrorFormatOptions {
  return {
    maskErrors: config.maskErrors,
    maskedMessage: config.maskedMessage,
    includeExtensions: config.includeExtensions,
    onError: config.onError
  };
}
