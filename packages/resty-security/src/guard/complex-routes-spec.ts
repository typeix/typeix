import {RouteParser} from "@typeix/router";
import {buildGuards} from "./builder";
import {matchesRoute, routeMatcher} from "./matcher";
import {identityOf} from "../identity/model";

/**
 * Complex route parity.
 *
 * The guard matcher must agree with the router on the routes the router actually accepts, otherwise
 * a security rule applies to a different set of requests than the endpoint it was written for. The
 * router's own `RouteParser` is the oracle: every case is asserted against it, not against a guess.
 */

const editor = identityOf({name: "ada", grants: ["ROLE_EDITOR"]});
const guest = identityOf({name: "guest", grants: [], authenticated: false});

/**
 * Route template, a path the router matches, a path the router does not match
 */
const ROUTES: Array<[string, string, string]> = [
  ["/users/<id>", "/users/42", "/users"],
  ["/users/<id:(\\d+)>", "/users/42", "/users/abc"],
  ["/files/<path:([\\s\\S]+)>", "/files/a/b/c.txt", "/files"],
  ["/org/<org>/team/<team>/members/<member>", "/org/acme/team/core/members/ada", "/org/acme/team/core"],
  ["/v<version:(\\d+)>/users/<id>", "/v2/users/7", "/vX/users/7"],
  ["/<lang:(en|de)>/docs/<page>", "/de/docs/intro", "/fr/docs/intro"],
  ["/prefix/<slug:([a-z0-9-]+)>", "/prefix/hello-world", "/prefix/Hello_World"],
  ["/static/path", "/static/path", "/static/path/1"],
  ["/a/<x>/b/<y>", "/a/1/b/2", "/a/1/c/2"],
  ["/deep/<a>/<b>/<c>", "/deep/1/2/3", "/deep/1/2"],
  ["/export/<format:(csv|json)>", "/export/csv", "/export/xml"],
  ["/tickets/<id:(\\d+)>/comments/<comment>", "/tickets/9/comments/3", "/tickets/x/comments/3"],
  ["/", "/", ""]
];

/**
 * `/docs/**` and `/**` are guard-only patterns: the router rejects them (`RouteParser` throws
 * "Nothing to repeat"), so they are asserted against the matcher alone.
 */
const GUARD_ONLY: Array<[string, string, string]> = [
  ["/docs/**", "/docs", "/other"],
  ["/docs/**", "/docs/a/b", "/docsx"],
  ["/docs/**", "/docs/deep/path/file", "/DOCS"],
  ["/docs/**", "/docs/", "/other"],
  /** `/**` also matches the bare prefix, so `/admin/**` covers `/admin` and everything below */
  ["/admin/**", "/admin/users/1/roles", "/administrator"],
  ["/**", "/any/thing", ""]
];

describe("complex route parity with the router", () => {

  /**
   * The one intentional divergence: the router's bare `<param>` compiles to `([\s\S]+)` and can
   * swallow `/`, so `/a/<x>/b/<y>` matches `/a/1/x/b/2`. The guard matcher keeps a bare parameter
   * inside one segment, because a security pattern has to be predictable — `/users/<id>` must not
   * also cover `/users/1/2/3/delete`. Anything that needs cross segment matching uses an explicit
   * inline pattern, exactly like the router.
   */
  const DIVERGENT: Array<[string, string]> = [
    ["/a/<x>/b/<y>", "/a/1/x/b/2"]
  ];

  describe("the router accepts what the test says it accepts", () => {
    for (const [template, matching, nonMatching] of ROUTES) {
      it(`${template}`, () => {
        const parser = new RouteParser(template);
        expect({template, path: matching, matched: parser.isValid(matching)})
          .toEqual({template, path: matching, matched: true});
        if (nonMatching.length > 0) {
          expect({template, path: nonMatching, matched: parser.isValid(nonMatching)})
            .toEqual({template, path: nonMatching, matched: false});
        }
      });
    }

    it("should accept a bare parameter that crosses a slash, which is why the matcher diverges", () => {
      expect(new RouteParser("/a/<x>/b/<y>").isValid("/a/1/x/b/2")).toBe(true);
    });

    it("should match the router on every inline pattern", () => {
      /** the router honours the inline pattern, and so does the guard matcher */
      for (const [template, matching, nonMatching] of ROUTES) {
        if (template.indexOf(":") === -1) {
          continue;
        }
        const parser = new RouteParser(template);
        const matcher = routeMatcher([template]);
        expect({template, path: matching, guard: matchesRoute(matcher, matching, "GET")})
          .toEqual({template, path: matching, guard: true});
        if (nonMatching.length > 0) {
          expect({template, path: nonMatching, guard: matchesRoute(matcher, nonMatching, "GET")})
            .toEqual({template, path: nonMatching, guard: parser.isValid(nonMatching)});
        }
      }
    });
  });

  describe("the guard matcher agrees with the router", () => {
    for (const [template, matching, nonMatching] of ROUTES) {
      it(`${template}`, () => {
        const matcher = routeMatcher([template]);
        expect({template, matched: matchesRoute(matcher, matching, "GET")})
          .toEqual({template, matched: true});
        if (nonMatching.length > 0) {
          expect({template, matched: matchesRoute(matcher, nonMatching, "GET")})
            .toEqual({template, matched: false});
        }
      });
    }

    it("should not let a parameter cross a slash, the documented divergence", () => {
      for (const [template, path] of DIVERGENT) {
        expect(new RouteParser(template).isValid(path)).toBe(true);
        expect(matchesRoute(routeMatcher([template]), path, "GET")).toBe(false);
      }
    });
  });

  describe("guard only patterns", () => {
    for (const [template, matching, nonMatching] of GUARD_ONLY) {
      it(`${template}`, () => {
        const matcher = routeMatcher([template]);
        expect({template, matched: matchesRoute(matcher, matching, "GET")}).toEqual({template, matched: true});
        if (nonMatching.length > 0) {
          expect({template, matched: matchesRoute(matcher, nonMatching, "GET")})
            .toEqual({template, matched: false});
        }
      });
    }
  });

  describe("a complex route decides correctly through the rule list", () => {

    it("should pick the rule for a multi parameter route", () => {
      const guards = buildGuards(builder => builder
        .match("/org/<org>/team/<team>/members/<member>", "inGrant('EDITOR') and #org == identity.tenant")
        .anyRequest("closed()"));
      const identity = identityOf({name: "ada", grants: ["ROLE_EDITOR"], attributes: {tenant: "acme"}});
      expect(guards.allows({
        path: "/org/acme/team/core/members/ada",
        method: "GET",
        params: {org: "acme", team: "core", member: "ada"}
      }, identity).allowed).toBe(true);
      expect(guards.allows({
        path: "/org/globex/team/core/members/ada",
        method: "GET",
        params: {org: "globex", team: "core", member: "ada"}
      }, identity).allowed).toBe(false);
    });

    it("should pick the rule for a wildcard tail route", () => {
      const guards = buildGuards(builder => builder
        .match("/files/<path:([\\s\\S]+)>", "inGrant('EDITOR')")
        .anyRequest("closed()"));
      expect(guards.allows({
        path: "/files/a/b/c.txt", method: "GET", params: {path: "a/b/c.txt"}
      }, editor).allowed).toBe(true);
      expect(guards.allows({
        path: "/files/a/b/c.txt", method: "GET", params: {path: "a/b/c.txt"}
      }, guest).allowed).toBe(false);
    });

    it("should pick the rule for a versioned prefix route", () => {
      const guards = buildGuards(builder => builder
        .match("/v<version:(\\d+)>/users/<id>", "header('x-api-version') == #version")
        .anyRequest("closed()"));
      expect(guards.allows({
        path: "/v2/users/7", method: "GET", params: {version: "2", id: "7"}, headers: {"x-api-version": "2"}
      }, editor).allowed).toBe(true);
      expect(guards.allows({
        path: "/v2/users/7", method: "GET", params: {version: "2", id: "7"}, headers: {"x-api-version": "3"}
      }, editor).allowed).toBe(false);
    });

    it("should let rule order decide between a wildcard tail and a specific prefix", () => {
      /** first match wins, so the wildcard declared first also covers /files/private */
      const wildcardFirst = buildGuards(builder => builder
        .match("/files/<path:([\\s\\S]+)>", "open()")
        .match("/files/private/**", "inGrant('ADMIN')")
        .anyRequest("closed()"));
      expect(wildcardFirst.allows({path: "/files/private/key", method: "GET"}, guest).allowed).toBe(true);

      /** declaring the specific rule first protects it */
      const specificFirst = buildGuards(builder => builder
        .match("/files/private/**", "inGrant('ADMIN')")
        .match("/files/<path:([\\s\\S]+)>", "open()")
        .anyRequest("closed()"));
      expect(specificFirst.allows({path: "/files/private/key", method: "GET"}, guest).allowed).toBe(false);
      expect(specificFirst.allows({path: "/files/public/readme", method: "GET"}, guest).allowed).toBe(true);
    });

    it("should deny a nested path that only the router would match", () => {
      /** `/a/<x>/b/<y>` and `/a/1/x/b/2`: the router says yes, a segment matcher says no */
      const guards = buildGuards(builder => builder
        .match("/a/<x>/b/<y>", "open()")
        .anyRequest("closed()"));
      expect(guards.allows({path: "/a/1/b/2", method: "GET"}, guest).allowed).toBe(true);
      expect(guards.allows({path: "/a/1/x/b/2", method: "GET"}, guest).allowed).toBe(false);
    });
  });
});
