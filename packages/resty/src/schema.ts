import {RouterError} from "@typeix/router";
import {isFunction} from "@typeix/utils";

/**
 * One issue a Standard Schema validator reported.
 * @since 9.8.0
 */
export interface StandardSchemaIssue {
  message: string;
  path?: ReadonlyArray<PropertyKey | {key: PropertyKey}>;
}

/**
 * Result of a Standard Schema validation.
 * @since 9.8.0
 */
export interface StandardSchemaResult {
  value?: any;
  issues?: ReadonlyArray<StandardSchemaIssue>;
}

/**
 * Structural Standard Schema v1 contract.
 *
 * Zod 3.24+, Zod 4, Valibot and ArkType all expose this shape, so `@typeix/resty` validates with
 * any of them without taking a dependency on one validator.
 *
 * @since 9.8.0
 */
export interface StandardSchema {
  "~standard": {
    version?: number;
    vendor?: string;
    validate: (value: unknown) => StandardSchemaResult | PromiseLike<StandardSchemaResult>;
  };
}

/**
 * Whether a value looks like a Standard Schema.
 * @param schema the candidate
 * @since 9.8.0
 */
export function isStandardSchema(schema: any): schema is StandardSchema {
  return schema !== null && typeof schema === "object" &&
    schema["~standard"] !== undefined && schema["~standard"] !== null &&
    isFunction(schema["~standard"].validate);
}

/**
 * Format one issue path as `a.b[0]`.
 * @param path the issue path
 */
function formatPath(path: StandardSchemaIssue["path"]): string {
  if (!Array.isArray(path) || path.length === 0) {
    return "";
  }
  return path.map(segment => {
    const key = typeof segment === "object" && segment !== null ? (segment as any).key : segment;
    return String(key);
  }).join(".");
}

/**
 * Validate a value against a Standard Schema, throwing a 400 `RouterError` on failure.
 *
 * The schema's parsed output replaces the input, so coercions and defaults declared in the schema
 * reach the handler. Issues are attached to the thrown error under `issues` for callers that want
 * to shape a detailed response.
 *
 * @param schema the Standard Schema
 * @param value the decoded value
 * @param source label used in the error message, e.g. `"Body"` or `"Query"`
 * @since 9.8.0
 */
export async function validateStandardSchema(
  schema: StandardSchema,
  value: any,
  source: string,
  status = 400
): Promise<any> {
  if (!isStandardSchema(schema)) {
    throw new RouterError(`@${source}: schema does not implement Standard Schema v1`, 500);
  }
  let result: StandardSchemaResult;
  try {
    result = await schema["~standard"].validate(value);
  } catch (error) {
    throw new RouterError(`@${source}: validation failed: ${error instanceof Error ? error.message : String(error)}`, status);
  }
  if (result === null || result === undefined || !Array.isArray(result.issues) || result.issues.length === 0) {
    return result !== null && result !== undefined && "value" in result ? result.value : value;
  }
  const issues = result.issues.map(issue => ({
    message: issue.message,
    path: Array.isArray(issue.path) ? issue.path.map(segment =>
      typeof segment === "object" && segment !== null ? (segment as any).key : segment
    ) : []
  }));
  const detail = issues.map(issue => {
    const path = formatPath(issue.path);
    return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
  }).join("; ");
  const routerError: any = new RouterError(`@${source}: ${detail}`, status);
  routerError.issues = issues;
  throw routerError;
}
