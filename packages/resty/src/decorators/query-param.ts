import {createParameterDecorator} from "@typeix/metadata";
import {StandardSchema} from "../schema";

/**
 * Prefix of every token a `@Query()` parameter resolves from.
 * @since 9.8.0
 */
export const QUERY_PARAM = "@typeix:query:";

/**
 * Options of a `@Query()` parameter.
 * @since 9.8.0
 */
export interface QueryOptions {
  /** type to build when no schema is given */
  type?: Function;
  /** Standard Schema validating the query object */
  schema?: StandardSchema;
  /** refuse a request without any query parameter with 400 */
  required?: boolean;
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name Query
 *
 * @description
 * Deliver the request query string to a handler parameter as an object.
 *
 * Without a schema, values are strings from `URLSearchParams`, coerced to the declared primitive
 * type (`number`, `boolean`) when the parameter is typed as one. With a schema, the object is
 * validated and the schema's parsed output is delivered.
 *
 * @param options type, schema and required flag
 */
export function Query(options: QueryOptions = {}): ParameterDecorator {
  return (target: Object, propertyKey: string | symbol | undefined, parameterIndex: number) => {
    createParameterDecorator(Query, {
      token: `${QUERY_PARAM}${String(propertyKey)}:${parameterIndex}`,
      options
    })(target, propertyKey, parameterIndex);
  };
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name QuerySchema
 *
 * @description
 * Shortcut for `@Query({schema})`.
 *
 * @param schema the Standard Schema validating the query object
 * @param options extra query options, merged under the schema
 */
export function QuerySchema(schema: StandardSchema, options: Omit<QueryOptions, "schema"> = {}): ParameterDecorator {
  return Query({...options, schema});
}
