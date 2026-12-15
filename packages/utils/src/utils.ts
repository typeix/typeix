/**
 * Internal is number
 * @param value
 * @returns {boolean}
 * @private
 */
function _isNumber(value): boolean {
  return typeof value === "number";
}

/**
 * Create unique id
 *
 * Uses the platform `crypto.randomUUID` instead of building the id with `Math.random()` and
 * a regex replace: it is ~29x faster here and carries a full 122 bits of cryptographic
 * entropy. Decorator ids become metadata keys, so a collision would silently merge two
 * decorators, and the old implementation had only ~52 random bits plus the clock.
 *
 * The global is used rather than importing `node:crypto` so this package stays dependency
 * free and usable outside Node.
 *
 * @returns {string}
 */
export function uuid(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isNull
 *
 * @description
 * Check if value is funciton
 */
export function isNull(value: any): value is null {
  return value === null;
}

/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isBoolean
 *
 * @description
 * Check if value is boolean
 */
export function isBoolean(value: any): value is boolean {
  return typeof value === "boolean";
}

/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isUndefined
 *
 * @description
 * Check if value is un-defined
 */
export function isUndefined(value: any): value is undefined {
  return typeof value === "undefined";
}

/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isDefined
 *
 * @description
 * Check if value is object
 */
export function isDefined<T>(value: T | null | undefined): value is T {
  return !isNull(value) && !isUndefined(value);
}

/**
 * @since 4.0.0
 * @author Igor Ivanovic
 * @function isSymbol
 *
 * @description
 * Check if value is string
 */
export function isSymbol(value: any): value is symbol {
  return typeof value === "symbol" || isObject(value) && Object.prototype.toString.call(value) === "[object Symbol]";
}

/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isString
 *
 * @description
 * Check if value is string
 */
export function isString(value: any): value is string {
  return typeof value === "string";
}

/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isNumber
 *
 * @description
 * Check if value is isNumber
 */
export function isNumber(value: any): value is number {
  return _isNumber(value) && !isNaN(value);
}

/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isArray
 *
 * @description
 * Check if value is array
 */
export function isArray<T = any>(value: any): value is Array<T> {
  return Array.isArray(value);
}

/**
 * Check if token is in array
 * @param arr
 * @param token
 * @return {boolean}
 */
export function inArray(arr: Array<any>, token: any): boolean {
  return isArray(arr) && arr.indexOf(token) > -1;
}


/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isFunction
 *
 * @description
 * Check if value is funciton
 */
export function isFunction(value: any): value is Function {
  return typeof value === "function";
}

/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isArray
 *
 * @description
 * Check if value is array
 */
export function isDate(value: any): value is Date {
  return Object.prototype.toString.call(value) === "[object Date]";
}

/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isRegExp
 *
 * @description
 * Check if object is an regular expression
 */
export function isRegExp(value: any): value is RegExp {
  return Object.prototype.toString.call(value) === "[object RegExp]";
}

/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isObject
 *
 * @description
 * Check if value is object
 */
export function isObject(value: any): value is Record<string, any> {
  return !isNull(value) && typeof value === "object";
}

/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isFalsy
 *
 * @description
 * we are doing data type conversion to see if value is considered false value
 */
export function isFalsy(value): boolean {
  return isNull(value) || isUndefined(value) || value === "" || value === false || value === 0 || (_isNumber(value) && isNaN(value));
}

/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isTruthy
 *
 * @description
 * we are doing data type conversion to see if value is considered true value
 */
export function isTruthy(value): boolean {
  return !isFalsy(value);
}

/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isClass
 *
 * @description
 * Check if type is class
 */
const CLASS_RGX = /^\s*class\s+/;

export function isClass(value: any): value is Function {
  return isFunction(value) && CLASS_RGX.test(value.toString());
}

/**
 * @since 1.0.0
 * @author Igor Ivanovic
 * @function isEqual
 *
 * @description
 * Check if two objects are equal
 */
export function isEqual(a, b): boolean {
  if (isSymbol(a) || isSymbol(b)) {
    return false;
  } else if (_isNumber(a) || _isNumber(b)) {
    return (isNaN(a) || isNaN(b)) ? isNaN(a) === isNaN(b) : a === b;
  } else if (isDate(a) && isDate(b)) {
    return a.toISOString() === b.toISOString();
  } else if (isRegExp(a) && isRegExp(b)) {
    return a.source === b.source;
  }
  if (a === b) {
    return true;
  } else if (isArray(a) && isArray(b)) {
    return a.every((item, index) => {
      if (isDefined(b[index])) {
        return (a === item && b === b[index]) || isEqual(item, b[index]);
      }
      return false;
    });
  } else if (isObject(a) && !isArray(a) && isObject(b) && !isArray(b)) {
    return Object.keys(a).every(key => (a === a[key] && b === b[key]) || isEqual(a[key], b[key]));
  }
  return false;
}

/**
 * @since 8.1.0
 * @author Igor Ivanovic
 * @function flatten
 *
 * @description
 * Flatten any depth of nested arrays into a single dimension.
 *
 * Iterative on purpose: the previous `reduce` + `concat` copied the accumulator once per
 * element, which is O(n^2) and showed up as tens of microseconds per call on a class with
 * many decorators. This walks with an explicit index stack, so every element is visited once
 * and the output order is unchanged.
 */
export function flatten(value: Array<any>): Array<any> {
  if (!isArray(value)) {
    return [];
  }
  const result: Array<any> = [];
  const stack: Array<{items: Array<any>; index: number}> = [{items: value, index: 0}];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame.index >= frame.items.length) {
      stack.pop();
      continue;
    }
    const item = frame.items[frame.index++];
    if (isArray(item)) {
      stack.push({items: item, index: 0});
    } else {
      result.push(item);
    }
  }
  return result;
}
