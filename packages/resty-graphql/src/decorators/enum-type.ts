import {isObject} from "@typeix/utils";

/**
 * @since 9.0.0
 * @interface
 * @name EnumTypeOptions
 *
 * @description
 * Enum registration options
 */
export interface EnumTypeOptions {
  name: string;
  description?: string;
}

const ENUM_OPTIONS = new WeakMap<object, EnumTypeOptions>();

/**
 * Register a TypeScript enum as a graphql enum type.
 *
 * A TypeScript enum is an object, not a class, so it cannot carry a decorator.
 * The name is required because a numeric enum has no readable runtime name.
 *
 * @param value enum object
 * @param options
 * @returns the enum object, so the call can wrap a declaration
 *
 * @example
 * export const Role = EnumType(RoleEnum, {name: "Role"});
 */
export function EnumType<T extends object>(value: T, options: EnumTypeOptions): T {
  if (isObject(value)) {
    ENUM_OPTIONS.set(value, options);
  }
  return value;
}

/**
 * Read enum registration options
 * @param value enum object
 */
export function getEnumOptions(value: object): EnumTypeOptions | undefined {
  return isObject(value) ? ENUM_OPTIONS.get(value) : undefined;
}

/**
 * Is a value a registered enum
 * @param value
 */
export function isRegisteredEnum(value: any): boolean {
  return isObject(value) && ENUM_OPTIONS.has(value);
}
