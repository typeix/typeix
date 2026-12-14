import {createMethodDecorator} from "@typeix/metadata";
import {StandardSchema} from "../schema";

/**
 * Options of `@ResponseSchema()`.
 * @since 9.8.0
 */
export interface ResponseSchemaOptions {
  /** set to false to disable validation without removing the decorator */
  enabled?: boolean;
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name ResponseSchema
 *
 * @description
 * Validate a handler's return value against a Standard Schema before it is serialised.
 *
 * A `Response`, `ReadableStream` or `Buffer` return is passed through untouched. A validation
 * failure is a server contract error (500); the schema's parsed output is what the router
 * serialises.
 *
 * @param schema the Standard Schema validating the return value
 * @param options enabled flag
 */
export function ResponseSchema(schema: StandardSchema, options: ResponseSchemaOptions = {}): MethodDecorator {
  return createMethodDecorator(ResponseSchema, {schema, enabled: options.enabled});
}
