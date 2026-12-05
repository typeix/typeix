import {GuardBuilder, buildGuards} from "./builder";
import {matchesRoute, normalizePattern, routeMatcher} from "./matcher";
import {identityOf, guestIdentity} from "../identity/model";

const editor = identityOf({name: "ada", grants: ["ROLE_EDITOR", "article:write"]});

describe("route matcher", () => {

  it("should normalise typeix templates", () => {
    expect(normalizePattern("/users/<id>")).toBe("/users/*");
    /** an inline pattern is kept, that is what makes the matcher agree with the router */
    expect(normalizePattern("/users/<id:(\\d+)>")).toBe("/users/*(\\d+)");
    expect(normalizePattern("/v<version:(\\d+)>/users")).toBe("/v*(\\d+)/users");
    expect(normalizePattern("/docs/")).toBe("/docs");
    expect(normalizePattern("/**")).toBe("/**");
    expect(normalizePattern("**")).toBe("/**");
  });

  it("should strip anchors written inside an inline pattern", () => {
    expect(normalizePattern("/x/<id:(^\\d+$)>")).toBe("/x/*(\\d+)");
    expect(normalizePattern("/x/<id:(^\\d+)>")).toBe("/x/*(\\d+)");
    expect(normalizePattern("/x/<id:(\\d+$)>")).toBe("/x/*(\\d+)");
  });

  it("should fall back to one segment for an unbalanced inline pattern", () => {
    /** a malformed template must not throw at match time, and must not widen the rule */
    const matcher = routeMatcher("/x/<id:(b>");
    expect(matchesRoute(matcher, "/x/anything", "GET")).toBe(true);
    expect(matchesRoute(matcher, "/x/a/b", "GET")).toBe(false);
  });

  it("should match exact, wildcard and prefix patterns", () => {
    const matcher = routeMatcher(["/health", "/docs/**", "/users/<id>"]);
    expect(matchesRoute(matcher, "/health", "GET")).toBe(true);
    expect(matchesRoute(matcher, "/docs", "GET")).toBe(true);
    expect(matchesRoute(matcher, "/docs/openapi.json", "GET")).toBe(true);
    expect(matchesRoute(matcher, "/docs/a/b", "GET")).toBe(true);
    expect(matchesRoute(matcher, "/users/7", "GET")).toBe(true);
    expect(matchesRoute(matcher, "/users/7/posts", "GET")).toBe(false);
    expect(matchesRoute(matcher, "/other", "GET")).toBe(false);
  });

  it("should restrict by method when asked", () => {
    const matcher = routeMatcher("/articles", ["POST"]);
    expect(matchesRoute(matcher, "/articles", "POST")).toBe(true);
    expect(matchesRoute(matcher, "/articles", "GET")).toBe(false);
    expect(matchesRoute(routeMatcher("/articles"), "/articles", "GET")).toBe(true);
  });

  it("should not treat a dot in a pattern as a wildcard", () => {
    expect(matchesRoute(routeMatcher("/openapi.json"), "/openapi.json", "GET")).toBe(true);
    expect(matchesRoute(routeMatcher("/openapi.json"), "/openapiXjson", "GET")).toBe(false);
  });
});

describe("GuardBuilder", () => {

  it("should be first match wins", () => {
    const guards = buildGuards(builder => builder
      .match("/admin/**", "inGrant('ADMIN')")
      .match("/admin/public", "allow()")
      .anyRequest("identified()"));
    /** the specific rule comes first, so it wins */
    expect(guards.allows({path: "/admin/public", method: "GET"}, editor).allowed).toBe(false);
  });

  it("should take the first rule when order puts the specific one first", () => {
    const guards = buildGuards(builder => builder
      .match("/admin/public", "allow()")
      .match("/admin/**", "inGrant('ADMIN')")
      .anyRequest("identified()"));
    expect(guards.allows({path: "/admin/public", method: "GET"}, editor).allowed).toBe(true);
    expect(guards.allows({path: "/admin/secret", method: "GET"}, editor).allowed).toBe(false);
  });

  it("should deny anything unmatched when there is no fallback", () => {
    const guards = buildGuards(builder => builder.match("/open", "allow()"));
    expect(guards.allows({path: "/open", method: "GET"}, guestIdentity()).allowed).toBe(true);
    expect(guards.allows({path: "/other", method: "GET"}, editor).allowed).toBe(false);
    expect(guards.hasFallback()).toBe(false);
  });

  it("should apply the fallback", () => {
    const guards = buildGuards(builder => builder
      .match("/open", "allow()")
      .anyRequest("identified()"));
    expect(guards.allows({path: "/other", method: "GET"}, editor).allowed).toBe(true);
    expect(guards.allows({path: "/other", method: "GET"}, guestIdentity()).allowed).toBe(false);
    expect(guards.hasFallback()).toBe(true);
  });

  it("should reject a rule declared after anyRequest", () => {
    expect(() => buildGuards(builder => builder
      .anyRequest("identified()")
      .match("/later", "allow()"))).toThrow(/after anyRequest/);
  });

  it("should reject anyRequest twice", () => {
    expect(() => buildGuards(builder => builder
      .anyRequest("identified()")
      .anyRequest("allow()"))).toThrow(/twice/);
  });

  it("should expose the declared rules in order", () => {
    const guards = buildGuards(builder => builder
      .match("/a", "allow()")
      .match("/b", "allow()")
      .anyRequest("deny()"));
    expect(guards.getRules().map(rule => rule.matcher.patterns[0])).toEqual(["/a", "/b", "/**"]);
  });

  it("should report which rule decided", () => {
    const guards = buildGuards(builder => builder.match("/a", "inGrant('EDITOR')"));
    expect(guards.allows({path: "/a", method: "GET"}, editor).rule).toContain("inGrant");
    expect(guards.allows({path: "/b", method: "GET"}, editor).rule).toBeUndefined();
  });

  it("should pass route params into the rule", () => {
    const guards = buildGuards(builder => builder
      .match("/users/<id>", "#id == identity.name"));
    expect(guards.allows({path: "/users/ada", method: "GET", params: {id: "ada"}}, editor).allowed).toBe(true);
    expect(guards.allows({path: "/users/bob", method: "GET", params: {id: "bob"}}, editor).allowed).toBe(false);
  });

  it("should be constructible directly", () => {
    const builder = new GuardBuilder();
    expect(builder.match("/x", "allow()")).toBe(builder);
    expect(builder.anyRequest("deny()")).toBe(builder);
    expect(builder.ruleFor("/x", "GET")?.source).toBe("allow()");
    expect(builder.ruleFor("/y", "GET")?.source).toBe("deny()");
  });
});
