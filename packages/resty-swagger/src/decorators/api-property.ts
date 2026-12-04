import {createPropertyDecorator} from "@typeix/metadata";

/**
 * @since 9.0.0
 * @interface
 * @name ApiPropertyOptions
 *
 * @description
 * Options for @ApiProperty, every unknown key is copied into the property schema
 *
 * @example
 * \@ApiProperty({example: "user-1", maxLength: 64})
 * id: string;
 *
 * \@ApiProperty({type: () => [PostDto]})
 * posts: PostDto[];
 */
export interface ApiPropertyOptions {
  /** any JSON Schema keyword is copied into the property schema */
  [key: string]: any;

  /** property name in generated schema, defaults to the class property key */
  name?: string;
  /** mark property as optional, defaults to true (property is required) */
  required?: boolean;
  /** explicit type, use a thunk for lazy or circular references */
  type?: any;
  /** wrap schema in an array */
  isArray?: boolean;
  /** enum object */
  enum?: any;
  /** register enum as a named component instead of inlining it */
  enumName?: string;
}

/**
 * Describe a model property
 * @decorator
 * @function
 * @name ApiProperty
 *
 * @param {ApiPropertyOptions} options
 * @returns {PropertyDecorator}
 */
export function ApiProperty(options?: ApiPropertyOptions): PropertyDecorator {
  return createPropertyDecorator(ApiProperty, options ?? {});
}

/**
 * Hide a model property from the generated schema
 * @decorator
 * @function
 * @name ApiHideProperty
 *
 * @returns {PropertyDecorator}
 */
export function ApiHideProperty(): PropertyDecorator {
  return createPropertyDecorator(ApiHideProperty, {});
}
