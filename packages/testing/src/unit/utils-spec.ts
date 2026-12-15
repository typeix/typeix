import {
  flatten,
  inArray,
  isArray,
  isBoolean,
  isClass,
  isDate,
  isDefined,
  isEqual,
  isFalsy,
  isFunction,
  isNull,
  isNumber,
  isObject,
  isRegExp,
  isString,
  isSymbol,
  isTruthy,
  isUndefined,
  uuid
} from "@typeix/utils";

describe("@typeix/utils predicates", () => {

  it("should narrow primitive and structural types", () => {
    expect(isNull(null)).toBe(true);
    expect(isNull(undefined)).toBe(false);
    expect(isUndefined(undefined)).toBe(true);
    expect(isDefined("x")).toBe(true);
    expect(isDefined(null)).toBe(false);
    expect(isBoolean(true)).toBe(true);
    expect(isString("s")).toBe(true);
    expect(isNumber(1)).toBe(true);
    expect(isNumber(NaN)).toBe(false);
    expect(isSymbol(Symbol("s"))).toBe(true);
    expect(isArray([1])).toBe(true);
    expect(isFunction(() => undefined)).toBe(true);
    expect(isDate(new Date())).toBe(true);
    expect(isRegExp(/a/)).toBe(true);
    expect(isObject({})).toBe(true);
    expect(isObject([])).toBe(true);
    expect(isObject(null)).toBe(false);
  });

  it("should classify truthy, falsy and class values", () => {
    expect(isFalsy(0)).toBe(true);
    expect(isFalsy("")).toBe(true);
    expect(isTruthy(1)).toBe(true);
    expect(isTruthy("x")).toBe(true);
    expect(isClass(class Foo {
    })).toBe(true);
    const Bar = class {
    };
    expect(isClass(Bar)).toBe(true);
    expect(isClass(() => undefined)).toBe(false);
    expect(isClass("not a class")).toBe(false);
  });

  it("should compare and flatten values", () => {
    expect(isEqual({a: [1, 2]}, {a: [1, 2]})).toBe(true);
    expect(isEqual({a: 1}, {a: 2})).toBe(false);
    expect(flatten([1, [2, [3]], 4])).toEqual([1, 2, 3, 4]);
    expect(inArray([1, 2], 2)).toBe(true);
    expect(inArray([1, 2], 3)).toBe(false);
  });

  it("should produce unique uuids", () => {
    const first = uuid();
    const second = uuid();
    expect(isString(first)).toBe(true);
    expect(first).not.toBe(second);
  });
});
