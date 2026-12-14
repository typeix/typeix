import {isStandardSchema} from "@typeix/resty";
import {SchemaObject} from "./openapi-types";

/**
 * Convert a Standard Schema to JSON Schema for OpenAPI output.
 *
 * Uses an inline `~standard.jsonSchema.input` when the library exposes one, otherwise the optional
 * `zod` package's `toJSONSchema` function when Zod 4 is installed. `zod` stays an optional peer:
 * a project without it keeps working and simply gets no schema for that decorator.
 *
 * @param schema the Standard Schema
 * @since 9.8.0
 */
export function schemaToJsonSchema(schema: any): SchemaObject | undefined {
  if (!isStandardSchema(schema)) {
    return undefined;
  }
  const candidate: any = schema;
  const inline = candidate["~standard"]?.jsonSchema?.input;
  if (inline !== null && typeof inline === "object") {
    return inline as SchemaObject;
  }
  if (typeof candidate.toJSONSchema === "function") {
    try {
      const result = candidate.toJSONSchema();
      if (result !== null && typeof result === "object") {
        return result as SchemaObject;
      }
    } catch {
      /** fall through to the zod package function */
    }
  }
  let zod: any;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    zod = require("zod");
  } catch {
    zod = undefined;
  }
  if (zod !== undefined && typeof zod.toJSONSchema === "function") {
    try {
      const result = zod.toJSONSchema(schema);
      if (result !== null && typeof result === "object") {
        return result as SchemaObject;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}
