import {isArray, isFunction, isNull, isNumber, isObject, isString} from "@typeix/utils";

const NUMERIC_KEY = /^\d+$/;

/**
 * Check if a value looks like a TypeScript enum object.
 *
 * Numeric enums carry a reverse mapping (`{0: "Admin", Admin: 0}`), string enums do not.
 * @param value
 */
export function isEnumType(value: any): boolean {
  if (!isObject(value) || isNull(value) || isArray(value) || isFunction(value)) {
    return false;
  }
  const names = enumMemberNames(value);
  return names.length > 0 && names.every(name => isString(value[name]) || isNumber(value[name]));
}

/**
 * Enum member names, reverse mapping keys are excluded
 * @param value enum object
 */
export function enumMemberNames(value: any): Array<string> {
  if (!isObject(value) || isNull(value)) {
    return [];
  }
  return Object.keys(value).filter(key => !NUMERIC_KEY.test(key));
}
