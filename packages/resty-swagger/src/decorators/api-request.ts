import {createMethodDecorator} from "@typeix/metadata";
import {SchemaObject} from "../schema/openapi-types";

export type ParameterLocation = "path" | "query" | "header" | "cookie";

/**
 * @since 9.0.0
 * @interface
 * @name ApiParamOptions
 *
 * @description
 * Parameter documentation options
 */
export interface ApiParamOptions {
  /** parameter location, set by ApiParam/ApiQuery/ApiHeader */
  in?: ParameterLocation;
  name?: string;
  description?: string;
  required?: boolean;
  deprecated?: boolean;
  type?: any;
  isArray?: boolean;
  enum?: any;
  example?: any;
  pattern?: string;
  schema?: SchemaObject;
}

/**
 * @since 9.0.0
 * @interface
 * @name ApiBodyOptions
 *
 * @description
 * Request body documentation options
 */
export interface ApiBodyOptions {
  type?: any;
  isArray?: boolean;
  required?: boolean;
  description?: string;
  schema?: SchemaObject;
  example?: any;
}

function normalize(options: ApiParamOptions | string, location: ParameterLocation): ApiParamOptions {
  const base: ApiParamOptions = typeof options === "string" ? {name: options} : (options ?? {});
  return {...base, in: location};
}

/**
 * Document a path parameter
 * @decorator
 * @function
 * @name ApiParam
 *
 * @param {ApiParamOptions|string} options
 * @returns {MethodDecorator}
 */
export function ApiParam(options: ApiParamOptions | string): MethodDecorator {
  return createMethodDecorator(ApiParam, normalize(options, "path"));
}

/**
 * Document a query parameter
 * @decorator
 * @function
 * @name ApiQuery
 *
 * @param {ApiParamOptions|string} options
 * @returns {MethodDecorator}
 */
export function ApiQuery(options: ApiParamOptions | string): MethodDecorator {
  return createMethodDecorator(ApiQuery, normalize(options, "query"));
}

/**
 * Document a header parameter
 * @decorator
 * @function
 * @name ApiHeader
 *
 * @param {ApiParamOptions|string} options
 * @returns {MethodDecorator}
 */
export function ApiHeader(options: ApiParamOptions | string): MethodDecorator {
  return createMethodDecorator(ApiHeader, normalize(options, "header"));
}

/**
 * Document a request body
 *
 * Body type cannot be reflected reliably, an explicit type is required when
 * resty resolves handler arguments through the injector.
 * @decorator
 * @function
 * @name ApiBody
 *
 * @param {ApiBodyOptions} options
 * @returns {MethodDecorator}
 */
export function ApiBody(options: ApiBodyOptions): MethodDecorator {
  return createMethodDecorator(ApiBody, options);
}
