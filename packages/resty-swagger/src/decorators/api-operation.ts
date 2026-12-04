import {createClassDecorator, createMethodDecorator} from "@typeix/metadata";

/**
 * @since 9.0.0
 * @interface
 * @name ApiOperationOptions
 *
 * @description
 * Operation level documentation options
 */
export interface ApiOperationOptions {
  summary?: string;
  description?: string;
  operationId?: string;
  deprecated?: boolean;
  tags?: Array<string>;
}

/**
 * Describe an endpoint
 * @decorator
 * @function
 * @name ApiOperation
 *
 * @param {ApiOperationOptions} options
 * @returns {MethodDecorator}
 */
export function ApiOperation(options: ApiOperationOptions): MethodDecorator {
  return createMethodDecorator(ApiOperation, options);
}

/**
 * Group endpoints by tags, controller level decorator
 * @decorator
 * @function
 * @name ApiTags
 *
 * @param {string} tags
 * @returns {ClassDecorator}
 */
export function ApiTags(...tags: Array<string>): ClassDecorator {
  return createClassDecorator(ApiTags, {tags});
}

/**
 * Exclude endpoint from generated document
 * @decorator
 * @function
 * @name ApiExcludeEndpoint
 *
 * @returns {MethodDecorator}
 */
export function ApiExcludeEndpoint(): MethodDecorator {
  return createMethodDecorator(ApiExcludeEndpoint, {});
}

/**
 * Exclude all controller endpoints from generated document
 * @decorator
 * @function
 * @name ApiExcludeController
 *
 * @returns {ClassDecorator}
 */
export function ApiExcludeController(): ClassDecorator {
  return createClassDecorator(ApiExcludeController, {});
}

/**
 * @since 9.0.0
 * @interface
 * @name ApiSchemaOptions
 *
 * @description
 * Component name and description override for a model class
 */
export interface ApiSchemaOptions {
  name?: string;
  description?: string;
}

/**
 * Override generated component name of a model
 * @decorator
 * @function
 * @name ApiSchema
 *
 * @param {ApiSchemaOptions} options
 * @returns {ClassDecorator}
 */
export function ApiSchema(options: ApiSchemaOptions): ClassDecorator {
  return createClassDecorator(ApiSchema, options);
}
