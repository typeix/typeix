import {convertPath, stripPattern} from "./path-converter";

describe("path-converter", () => {

  it("should strip regex anchors and capture group", () => {
    expect(stripPattern("(\\d+)")).toBe("\\d+");
    expect(stripPattern("([^/]+)")).toBe("[^/]+");
    expect(stripPattern("^(\\d{2})$")).toBe("\\d{2}");
    expect(stripPattern("[a-z-]+")).toBe("[a-z-]+");
  });

  it("should convert a named parameter", () => {
    expect(convertPath("/users/<id>")).toEqual({
      path: "/users/{id}",
      params: [{name: "id"}],
      expressible: true
    });
  });

  it("should convert a typed parameter and keep its pattern", () => {
    expect(convertPath("/users/<id:(\\d+)>")).toEqual({
      path: "/users/{id}",
      params: [{name: "id", pattern: "\\d+"}],
      expressible: true
    });
  });

  it("should convert multiple parameters", () => {
    const result = convertPath("/org/<org:\\w+>/user/<user>");
    expect(result.path).toBe("/org/{org}/user/{user}");
    expect(result.params).toEqual([{name: "org", pattern: "\\w+"}, {name: "user"}]);
    expect(result.expressible).toBe(true);
  });

  it("should keep the root path", () => {
    expect(convertPath("/")).toEqual({path: "/", params: [], expressible: true});
  });

  it("should reject a wildcard route", () => {
    const result = convertPath("*");
    expect(result.expressible).toBe(false);
    expect(result.reason).toContain("wildcard");
  });

  it("should reject an empty path", () => {
    expect(convertPath("").expressible).toBe(false);
  });

  it("should reject a route without leading slash (regexp source)", () => {
    const result = convertPath("^\\/v\\d+$");
    expect(result.expressible).toBe(false);
    expect(result.reason).toContain("must start with /");
  });

  it("should reject a regexp inside a route", () => {
    const result = convertPath("/users/(\\d+)");
    expect(result.expressible).toBe(false);
    expect(result.reason).toContain("regular expression");
  });

  it("should reject a malformed parameter", () => {
    const result = convertPath("/users/<id");
    expect(result.expressible).toBe(false);
    expect(result.reason).toContain("malformed");
  });

  it("should reject an invalid parameter name", () => {
    const result = convertPath("/users/<a b>");
    expect(result.expressible).toBe(false);
    expect(result.reason).toContain("invalid OpenAPI name");
  });
});
