import {createClassDecorator, createPropertyDecorator} from "@typeix/metadata";
import {isFunction, isObject, isString} from "@typeix/utils";

/**
 * @since 9.0.0
 * @interface
 * @name TypeOptions
 *
 * @description
 * Options shared by @ObjectType and @InputType
 */
export interface TypeOptions {
  /** graphql type name, defaults to the class name */
  name?: string;
  description?: string;
}

/**
 * @since 9.0.0
 * @interface
 * @name FieldOptions
 *
 * @description
 * Field options, `type` accepts a class, an enum or a lazy thunk
 */
export interface FieldOptions {
  /** explicit type, use a thunk for lazy, list or circular references */
  type?: any;
  /** field is nullable, defaults to false */
  nullable?: boolean;
  description?: string;
  deprecationReason?: string;
  /** name override, defaults to the property key */
  name?: string;
  /** default value, also marks the field optional in an input type */
  defaultValue?: any;
  /** custom resolver for an object field */
  resolve?: (source: any, args: any, context: any, info: any) => any;
}

function isTypeArg(value: any): boolean {
  return isFunction(value) || (isObject(value) && !isString(value) && Object.keys(value).length > 0);
}

function fieldArgs(typeOrOptions?: any, options?: FieldOptions): any {
  if (isFunction(typeOrOptions)) {
    return {...(options ?? {}), type: typeOrOptions};
  }
  if (isString(typeOrOptions)) {
    return {...(options ?? {}), name: typeOrOptions};
  }
  return {...(typeOrOptions ?? {})};
}

/**
 * Declare a graphql object type
 * @decorator
 * @function
 * @name ObjectType
 *
 * @param {TypeOptions|string} options
 * @returns {ClassDecorator}
 */
export function ObjectType(options?: TypeOptions | string): ClassDecorator {
  const config: TypeOptions = typeof options === "string" ? {name: options} : (options ?? {});
  return createClassDecorator(ObjectType, config);
}

/**
 * Declare a graphql input type
 * @decorator
 * @function
 * @name InputType
 *
 * @param {TypeOptions|string} options
 * @returns {ClassDecorator}
 */
export function InputType(options?: TypeOptions | string): ClassDecorator {
  const config: TypeOptions = typeof options === "string" ? {name: options} : (options ?? {});
  return createClassDecorator(InputType, config);
}

/**
 * Declare an object or input field
 * @decorator
 * @function
 * @name Field
 *
 * @param {Function|FieldOptions} typeOrOptions type thunk or options
 * @param {FieldOptions} options options when a type thunk is passed
 * @returns {PropertyDecorator}
 *
 * @example
 * \@Field(() => User, {nullable: true})
 * author: User;
 */
export function Field(typeOrOptions?: any, options?: FieldOptions): PropertyDecorator {
  return createPropertyDecorator(Field, fieldArgs(typeOrOptions, options));
}

/**
 * Skip a property when building the schema
 * @decorator
 * @function
 * @name HideField
 *
 * @returns {PropertyDecorator}
 */
export function HideField(): PropertyDecorator {
  return createPropertyDecorator(HideField, {});
}

export {isTypeArg};
