import {isArray, isFunction, isNull, isNumber, isObject, isString} from "@typeix/utils";
import {SchemaObject} from "./openapi-types";

/**
 * Reflected constructor to JSON Schema resolution.
 *
 * `emitDecoratorMetadata` only gives us constructors. Interfaces, type aliases,
 * unions and generics are erased to `Object` at runtime, which is reported as a
 * diagnostic instead of being silently emitted as an empty schema.
 */

const PRIMITIVES: Array<[Function, SchemaObject]> = [
  [String, {type: "string"}],
  [Number, {type: "number"}],
  [Boolean, {type: "boolean"}],
  [BigInt, {type: "integer", format: "int64"}],
  [Date, {type: "string", format: "date-time"}]
];

const NUMERIC_KEY = /^\d+$/;

export interface TypeResolveContext {
  /**
   * Register a class as a component and return the component name.
   */
  register(Class: Function): string;

  /**
   * Report a schema resolution problem.
   */
  warn(message: string): void;
}

/**
 * Check if a value looks like a TypeScript enum object (numeric or string enum).
 * @param value
 */
export function isEnumType(value: any): boolean {
  if (!isObject(value) || isNull(value) || isArray(value) || isFunction(value)) {
    return false;
  }
  const keys = Object.keys(value);
  const nonNumericKeys = keys.filter(key => !NUMERIC_KEY.test(key));
  if (nonNumericKeys.length === 0) {
    return false;
  }
  return nonNumericKeys.every(key => isString(value[key]) || isNumber(value[key]));
}

/**
 * Extract enum values, numeric enums keep their numeric values.
 * @param value enum object
 */
export function enumValues(value: any): Array<string | number> {
  return Object.keys(value)
    .filter(key => !NUMERIC_KEY.test(key))
    .map(key => value[key]);
}

/**
 * Build JSON Schema for an enum object.
 * @param value enum object
 */
export function enumSchema(value: any): SchemaObject {
  const values = enumValues(value);
  const type = values.every(item => isString(item)) ? "string" : "integer";
  return {type, enum: values};
}

/**
 * Is a constructable/functional type that must not be treated as a request body.
 * @param type
 */
export function isPrimitiveType(type: any): boolean {
  return PRIMITIVES.some(([ctor]) => ctor === type) || type === Array || type === Object || type === Buffer;
}

/**
 * Resolve lazy type references: `type: () => Dto` or `type: () => [Dto]`.
 *
 * Only arrow functions and bindings are invoked (`prototype === undefined`),
 * classes and regular functions are returned untouched so a class is never
 * accidentally invoked as a factory.
 * @param type
 */
export function resolveTypeArg(type: any): any {
  if (isFunction(type) && type.prototype === undefined) {
    return type();
  }
  return type;
}

/**
 * Resolve reflected or explicit type to JSON Schema.
 * @param type
 * @param context
 */
export function resolveSchema(type: any, context: TypeResolveContext): SchemaObject {
  if (type === undefined || isNull(type)) {
    return {};
  }
  if (isArray(type)) {
    const [item] = type;
    return {type: "array", items: resolveSchema(item, context)};
  }
  if (!isFunction(type)) {
    if (isObject(type) && isEnumType(type)) {
      return enumSchema(type);
    }
    return isObject(type) ? type : {};
  }
  const primitive = PRIMITIVES.find(([ctor]) => ctor === type);
  if (primitive) {
    return {...primitive[1]};
  }
  if (type === Buffer) {
    return {type: "string", format: "binary"};
  }
  if (type === Array) {
    return {type: "array", items: {}};
  }
  if (type === Object) {
    context.warn(
      "reflected type is Object (interface, type alias, union or `import type`), annotate it with an explicit type"
    );
    return {};
  }
  if (type === Function || type.name === "Promise") {
    context.warn(`unsupported reflected type: ${type.name || "Function"}, annotate it with an explicit type`);
    return {};
  }
  const name = context.register(type);
  return {$ref: `#/components/schemas/${name}`};
}

/**
 * Merge decorator options with the reflected type into one schema.
 * @param options decorator arguments
 * @param context
 * @param fallback reflected type
 */
export function schemaFromOptions(
  options: any,
  context: TypeResolveContext,
  fallback?: any
): SchemaObject {
  if (isObject(options) && isObject(options.schema) && !isArray(options.schema)) {
    return options.schema;
  }
  let schema: SchemaObject = {};
  if (isObject(options) && options.type !== undefined) {
    schema = resolveSchema(resolveTypeArg(options.type), context);
  } else if (isObject(options) && options.enum !== undefined) {
    schema = enumSchema(options.enum);
  } else {
    schema = resolveSchema(fallback, context);
  }
  if (Object.keys(schema).length === 0) {
    schema = {type: "string"};
  }
  return schema;
}
