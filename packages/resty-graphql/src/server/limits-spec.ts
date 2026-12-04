import {parse} from "graphql";
import {checkQueryLimits, measureQueryShape, QueryShape} from "./limits";

function shape(query: string): QueryShape {
  return measureQueryShape(parse(query));
}

describe("query limits", () => {

  it("should measure depth of a flat query", () => {
    expect(shape("{ a b c }")).toEqual({depth: 1, fieldCount: 3});
  });

  it("should measure nested depth", () => {
    expect(shape("{ a { b { c } } d }")).toEqual({depth: 3, fieldCount: 4});
  });

  it("should treat inline fragments as transparent", () => {
    expect(shape("{ a { ... on T { b { c } } } }")).toEqual({depth: 3, fieldCount: 3});
  });

  it("should expand fragment spreads without adding depth", () => {
    expect(shape("query { a { ...F } } fragment F on T { b { c } }")).toEqual({depth: 3, fieldCount: 3});
  });

  it("should survive a fragment cycle", () => {
    const query = "query { a { ...A } } fragment A on T { b { ...B } } fragment B on T { c { ...A } }";
    const result = shape(query);
    expect(result.depth).toBeGreaterThan(0);
    expect(Number.isFinite(result.depth)).toBe(true);
  });

  it("should ignore an unknown fragment instead of throwing", () => {
    expect(shape("query { a { ...Missing } }").depth).toBe(1);
  });

  it("should take the most expensive operation, not the sum", () => {
    const query = "query A { a } query B { a { b { c { d } } } }";
    expect(shape(query)).toEqual({depth: 4, fieldCount: 4});
  });

  it("should count aliased fields", () => {
    expect(shape("{ a: a b: a c: a }").fieldCount).toBe(3);
  });

  it("should not throw on an empty selection set", () => {
    expect(shape("query { __typename }")).toEqual({depth: 1, fieldCount: 1});
  });

  it("should allow a document within the limits", () => {
    const result = checkQueryLimits(parse("{ a { b } }"), {maxDepth: 2, maxFieldCount: 2});
    expect(result).toEqual({depth: 2, fieldCount: 2, ok: true});
  });

  it("should reject a document over the depth limit", () => {
    const result = checkQueryLimits(parse("{ a { b { c } } }"), {maxDepth: 2});
    expect(result.ok).toBe(false);
    expect(result.message).toBe("Query depth 3 exceeds the maximum of 2");
  });

  it("should reject a document over the field limit", () => {
    const result = checkQueryLimits(parse("{ a b c }"), {maxFieldCount: 2});
    expect(result.ok).toBe(false);
    expect(result.message).toBe("Query selects 3 fields, the maximum is 2");
  });

  it("should disable a check when the limit is undefined", () => {
    expect(checkQueryLimits(parse("{ a { b { c } } }"), {}).ok).toBe(true);
    expect(checkQueryLimits(parse("{ a { b { c } } }")).ok).toBe(true);
  });

  it("should reject at exactly one over the limit only", () => {
    expect(checkQueryLimits(parse("{ a { b } }"), {maxDepth: 2}).ok).toBe(true);
    expect(checkQueryLimits(parse("{ a { b { c } } }"), {maxDepth: 2}).ok).toBe(false);
  });
});
