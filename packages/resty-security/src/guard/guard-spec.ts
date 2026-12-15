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

describe("route-keyed guard cache", () => {

  const support = identityOf({name: "sam", grants: ["ROLE_SUPPORT"]});
  const viewer = identityOf({name: "vic", grants: ["ROLE_VIEWER"]});
  const admin = identityOf({name: "ada", grants: ["ROLE_ADMIN"]});

  it("should resolve the guard rule once per route rule, method and path and reuse it", () => {
    const guards = buildGuards(builder => builder
      .match("/articles", "inGrant('EDITOR')")
      .anyRequest("identified()"));
    const routeKey = {};
    const request = {path: "/articles", method: "GET"};
    expect(guards.allowsForRoute(routeKey, request, editor)).toEqual(guards.allows(request, editor));
    const spy = jest.spyOn(guards, "ruleFor");
    expect(guards.allowsForRoute(routeKey, request, editor).allowed).toBe(true);
    expect(guards.allowsForRoute(routeKey, request, editor).allowed).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });

  it("should keep method-specific rules apart under one route key", () => {
    const guards = buildGuards(builder => builder
      .match("/items", "inGrant('EDITOR')", ["POST"])
      .anyRequest("identified()"));
    const routeKey = {};
    expect(guards.allowsForRoute(routeKey, {path: "/items", method: "POST"}, editor).allowed).toBe(true);
    expect(guards.allowsForRoute(routeKey, {path: "/items", method: "GET"}, editor).allowed).toBe(true);
    expect(guards.allowsForRoute(routeKey, {path: "/items", method: "GET"}, guestIdentity()).allowed).toBe(false);
    expect(guards.allowsForRoute(routeKey, {path: "/items", method: "POST"}, guestIdentity()).allowed).toBe(false);
  });

  it("should keep inline-constraint matching exact within one parameterized route", () => {
    const guards = buildGuards(builder => builder
      .match("/users/<id:(\\d+)>", "inGrant('SUPPORT')")
      .match("/users/**", "inGrant('VIEWER')"));
    const routeKey = {};
    /** seed the cache with the numeric path first, then check the non-numeric path */
    expect(guards.allowsForRoute(routeKey, {path: "/users/42", method: "GET"}, support).allowed).toBe(true);
    expect(guards.allowsForRoute(routeKey, {path: "/users/42", method: "GET"}, viewer).allowed).toBe(false);
    expect(guards.allowsForRoute(routeKey, {path: "/users/abc", method: "GET"}, support).allowed).toBe(false);
    expect(guards.allowsForRoute(routeKey, {path: "/users/abc", method: "GET"}, viewer).allowed).toBe(true);
    /** and in the opposite insertion order */
    const secondKey = {};
    expect(guards.allowsForRoute(secondKey, {path: "/users/abc", method: "GET"}, viewer).allowed).toBe(true);
    expect(guards.allowsForRoute(secondKey, {path: "/users/42", method: "GET"}, support).allowed).toBe(true);
  });

  it("should keep a literal guard rule overriding a parameterized route exact per path", () => {
    const guards = buildGuards(builder => builder
      .match("/users/admin", "inGrant('ADMIN')")
      .match("/users/<id>", "inGrant('VIEWER')"));
    const routeKey = {};
    expect(guards.allowsForRoute(routeKey, {path: "/users/admin", method: "GET"}, admin).allowed).toBe(true);
    expect(guards.allowsForRoute(routeKey, {path: "/users/bob", method: "GET"}, admin).allowed).toBe(false);
    expect(guards.allowsForRoute(routeKey, {path: "/users/bob", method: "GET"}, viewer).allowed).toBe(true);
    expect(guards.allowsForRoute(routeKey, {path: "/users/admin", method: "GET"}, viewer).allowed).toBe(false);
  });

  it("should invalidate cached decisions when the rule list changes", () => {
    const guards = buildGuards(builder => builder.match("/a", "allow()"));
    const routeKey = {};
    const request = {path: "/b", method: "GET"};
    expect(guards.allowsForRoute(routeKey, request, guestIdentity()).allowed).toBe(false);
    guards.match("/b", "allow()");
    expect(guards.allowsForRoute(routeKey, request, guestIdentity()).allowed).toBe(true);
  });

  it("should fall back to the linear scan when no route key is available", () => {
    const guards = buildGuards(builder => builder
      .match("/a", "allow()")
      .anyRequest("identified()"));
    const request = {path: "/a", method: "GET"};
    expect(guards.allowsForRoute(undefined, request, guestIdentity())).toEqual(guards.allows(request, guestIdentity()));
  });
});
