import {createMethodDecorator} from "@typeix/metadata";
import {SchemaObject} from "../schema/openapi-types";

/**
 * @since 9.0.0
 * @interface
 * @name ApiResponseOptions
 *
 * @description
 * Response documentation options
 */
export interface ApiResponseOptions {
  /** HTTP status code, defaults to 200 */
  status?: number;
  description?: string;
  type?: any;
  isArray?: boolean;
  schema?: SchemaObject;
  example?: any;
  /** content type override, defaults to type inference or application/json */
  contentType?: string;
  headers?: Record<string, any>;
}

/**
 * Document a response, can be repeated for multiple status codes
 * @decorator
 * @function
 * @name ApiResponse
 *
 * @param {ApiResponseOptions} options
 * @returns {MethodDecorator}
 */
export function ApiResponse(options: ApiResponseOptions = {}): MethodDecorator {
  return createMethodDecorator(ApiResponse, options);
}

/**
 * Override response content type, metadata only, does not touch runtime
 * @decorator
 * @function
 * @name ApiProduces
 *
 * @param {string} value content type
 * @returns {MethodDecorator}
 */
export function ApiProduces(value: string): MethodDecorator {
  return createMethodDecorator(ApiProduces, {value});
}
