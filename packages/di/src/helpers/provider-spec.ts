import {Injectable} from "../decorators/injectable";
import {getProviderName, ProviderList, shiftLeft, shiftRight, verifyProviders} from "./provider";

describe("provider", () => {


  test("merge providers", async () => {
    @Injectable()
    class A {}

    @Injectable()
    class B {}

    @Injectable()
    class C {}

    expect(shiftLeft(
      [{provide: B, useClass: C}],
      verifyProviders([A, B])
    )).toEqual([
      {provide: B, useClass: C},
      {provide: A, useClass: A}
    ]);

    expect(shiftRight(
      [{provide: B, useClass: C}],
      verifyProviders([A, B])
    )).toEqual([
      {provide: A, useClass: A},
      {provide: B, useClass: C}
    ]);
  });

  test("shift preserves order and source precedence", async () => {
    /** a token already in source must not be overwritten by target, and target order is kept */
    const source = [{provide: "b", useValue: 1}, {provide: "a", useValue: 2}];
    const target = [{provide: "a", useValue: 3}, {provide: "c", useValue: 4}, {provide: "d", useValue: 5}];

    expect(shiftLeft(source, target).map(item => item.provide)).toEqual(["b", "a", "c", "d"]);
    expect(shiftLeft(source, target)[1]).toBe(source[1]);
    expect(shiftRight(source, target).map(item => item.provide)).toEqual(["c", "d", "b", "a"]);
  });

  test("shift keeps duplicates inside target", async () => {
    /** `find` used to check source only, so a repeated token in target stays repeated */
    const source = [{provide: "a", useValue: 1}];
    const target = [{provide: "b", useValue: 2}, {provide: "b", useValue: 3}];
    expect(shiftLeft(source, target).map(item => item.provide)).toEqual(["a", "b", "b"]);
    expect(shiftRight(source, target).map(item => item.provide)).toEqual(["b", "b", "a"]);
  });

  test("shift handles empty lists", async () => {
    expect(shiftLeft([], [])).toEqual([]);
    expect(shiftRight([], [])).toEqual([]);
    expect(shiftLeft([{provide: "a", useValue: 1}], []).map(item => item.provide)).toEqual(["a"]);
    expect(shiftRight([], [{provide: "b", useValue: 2}]).map(item => item.provide)).toEqual(["b"]);
  });

  test("shift does not scan the source per element", async () => {
    const source = Array.from({length: 200}, (_, index) => ({provide: `s${index}`, useValue: index}));
    const target = Array.from({length: 200}, (_, index) => ({provide: `t${index}`, useValue: index}));
    const find = jest.spyOn(Array.prototype, "find");
    try {
      expect(shiftLeft(source, target).length).toBe(400);
      expect(shiftRight(source, target).length).toBe(400);
      expect(find).not.toHaveBeenCalled();
    } finally {
      find.mockRestore();
    }
  });

  test("getProviderName", async () => {
    @Injectable()
    class A {}

    @Injectable()
    class B {}

    @Injectable()
    class C {}

    expect(getProviderName(Injectable)).toEqual("Injectable");
    expect(getProviderName("Injectable")).toEqual("Injectable");
    expect(getProviderName({provide: Injectable, useValue: "Injectable"})).toEqual("Injectable");
    expect(getProviderName(function (){})).toEqual("Function");
    expect(getProviderName(undefined)).toBe(null);
  });


  test("ProviderList", async () => {
    let k1 = "method";
    const list = new ProviderList([k1]);
    list.set(k1, 1);
    expect(list.has(k1)).toBeTruthy();
    expect(list.get(k1)).toBe(1);
    expect(list.isMutable(k1)).toBeTruthy();
    list.set(k1, 2);
    expect(list.has(k1)).toBeTruthy();
    expect(list.get(k1)).toBe(2);

    let k2 = "immutable";
    list.set(k2, 3);
    expect(list.has(k2)).toBeTruthy();
    expect(list.get(k2)).toBe(3);

    expect(() => {
      list.set(k2, 4);
    }).toThrow(`${getProviderName(k2)} is already defined in injector, value: 4`);

    /** an explicit replacement is allowed, that is the whole point of `override` */
    list.override(k2, 5);
    expect(list.get(k2)).toBe(5);

    expect(verifyProviders(null as any)).toEqual([]);
  });
});
