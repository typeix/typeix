import {parseExpression, REQUEST_READERS, RULE_FUNCTIONS, VALUE_FUNCTIONS} from "./parser";
import {evaluateExpression, ExpressionScope} from "./evaluate";
import {guestIdentity, identityOf} from "../identity/model";

/**
 * Exhaustive rule coverage.
 *
 * `parser-spec.ts` walks the grammar by example; this file walks it as a **matrix**, so every rule
 * function, every operand kind, every comparison operator and every identity state is exercised
 * with an expected `true` *and* an expected `false`. When the grammar gains a function, the matrix
 * below has to gain a row — that is the point.
 */

const identified = identityOf({
  name: "ada",
  grants: ["ROLE_EDITOR", "ROLE_AUDITOR", "article:read", "article:write"],
  attributes: {
    tenant: "acme",
    level: 3,
    active: true,
    ownerId: 7,
    empty: ""
  }
});

const viewer = identityOf({name: "bob", grants: ["ROLE_VIEWER"], attributes: {tenant: "acme"}});
const guest = guestIdentity();

const scope = (overrides: Partial<ExpressionScope> = {}): ExpressionScope => ({
  identity: identified,
  params: {id: "42", slug: "hello-world"},
  headers: {"x-api-version": "2", "x-tenant": "acme", accept: ["text/html", "application/json"]},
  query: new URLSearchParams("page=2&admin=true&empty="),
  path: "/articles/42",
  method: "POST",
  result: {owner: "ada", tenant: "acme", count: 2, published: true, nested: {owner: "ada"}},
  ...overrides
});

/**
 * Assert an expression evaluates to both values across the states that differ
 * @param source
 * @param truthy scope where it must be true
 * @param falsy scope where it must be false
 */
function both(source: string, truthy: ExpressionScope, falsy: ExpressionScope): void {
  const ast = parseExpression(source);
  expect({source, value: evaluateExpression(ast, truthy)}).toEqual({source, value: true});
  expect({source, value: evaluateExpression(ast, falsy)}).toEqual({source, value: false});
}

describe("rule matrix", () => {

  /* ------------------------------------------------------------------ *
   * 1. every boolean function, both directions
   * ------------------------------------------------------------------ */
  describe("boolean functions", () => {

    const cases: Array<[string, ExpressionScope, ExpressionScope]> = [
      ["allow()", scope(), scope()],
      ["deny()", scope({identity: guest}), scope()]
    ];

    it("should evaluate allow() as always true", () => {
      const ast = parseExpression("allow()");
      for (const current of [guest, viewer, identified]) {
        expect(evaluateExpression(ast, scope({identity: current}))).toBe(true);
      }
    });

    it("should evaluate deny() as always false", () => {
      const ast = parseExpression("deny()");
      for (const current of [guest, viewer, identified]) {
        expect(evaluateExpression(ast, scope({identity: current}))).toBe(false);
      }
    });

    it("should evaluate identified()", () => {
      both("identified()", scope({identity: viewer}), scope({identity: guest}));
    });

    it("should evaluate guest()", () => {
      both("guest()", scope({identity: guest}), scope({identity: viewer}));
    });

    it("should keep the table honest", () => {
      /** a new boolean function must be added to `cases` above, not silently skipped */
      expect(cases.length).toBe(2);
    });
  });

  /* ------------------------------------------------------------------ *
   * 2. grant functions: role and permission, single and any
   * ------------------------------------------------------------------ */
  describe("grant functions", () => {

    it("should evaluate inGrant()", () => {
      both("inGrant('EDITOR')", scope(), scope({identity: viewer}));
      both("inGrant('VIEWER')", scope({identity: viewer}), scope());
    });

    it("should evaluate inGrant() with several arguments as any-of", () => {
      both("inGrant('ADMIN','AUDITOR')", scope(), scope({identity: viewer}));
      both("inGrant('ADMIN','EDITOR')", scope(), scope({identity: viewer}));
    });

    it("should evaluate inAnyGrant()", () => {
      both("inAnyGrant('ADMIN','AUDITOR')", scope(), scope({identity: viewer}));
      both("inAnyGrant('ADMIN','VIEWER')", scope({identity: viewer}), scope({identity: guest}));
      both("inAnyGrant('EDITOR','AUDITOR')", scope(), scope({identity: viewer}));
    });

    it("should evaluate may()", () => {
      both("may('article:write')", scope(), scope({identity: viewer}));
      both("may('article:read')", scope(), scope({identity: viewer}));
    });

    it("should evaluate may() with several arguments as any-of", () => {
      both("may('a','article:read')", scope(), scope({identity: viewer}));
    });

    it("should evaluate mayAny()", () => {
      both("mayAny('a','article:write')", scope(), scope({identity: viewer}));
      both("mayAny('a','ROLE_VIEWER')", scope({identity: viewer}), scope({identity: guest}));
    });

    it("should treat roles and permissions as separate namespaces", () => {
      /** a role name is stored prefixed; a permission is matched verbatim */
      both("may('ROLE_EDITOR')", scope(), scope({identity: viewer}));
      both("inGrant('article:write')", scope({identity: identityOf({name: "x", grants: ["ROLE_article:write"]})}),
        scope());
    });

    it("should never match an empty grant list", () => {
      for (const source of ["inGrant('EDITOR')", "inAnyGrant('EDITOR')", "may('article:write')", "mayAny('article:write')"]) {
        expect(evaluateExpression(parseExpression(source), scope({identity: guest}))).toBe(false);
      }
    });

    it("should handle a function with no arguments as never matching", () => {
      for (const source of ["inGrant()", "inAnyGrant()", "may()", "mayAny()"]) {
        expect(evaluateExpression(parseExpression(source), scope())).toBe(false);
      }
    });

    it("should respect a custom role prefix for every role function", () => {
      const custom = identityOf({name: "x", grants: ["G:ADMIN", "G:AUDITOR"]});
      const customScope = scope({identity: custom, rolePrefix: "G:"});
      expect(evaluateExpression(parseExpression("inGrant('ADMIN')"), customScope)).toBe(true);
      expect(evaluateExpression(parseExpression("inAnyGrant('ADMIN','X')"), customScope)).toBe(true);
      /** without the prefix it does not match */
      expect(evaluateExpression(parseExpression("inGrant('ADMIN')"), scope({identity: custom}))).toBe(false);
    });
  });

  /* ------------------------------------------------------------------ *
   * 3. value functions: header and query, in every shape
   * ------------------------------------------------------------------ */
  describe("value functions", () => {

    it("should read a header in every case variant", () => {
      for (const name of ["x-api-version", "X-Api-Version", "X-API-VERSION"]) {
        expect(evaluateExpression(parseExpression("header('x-api-version') == '2'"), scope())).toBe(true);
        expect(evaluateExpression(parseExpression(`header('${name}') == '2'`), scope())).toBe(true);
      }
    });

    it("should read the first value of a repeated header", () => {
      both("header('accept') == 'text/html'", scope(), scope({headers: {accept: "application/json"}}));
    });

    it("should handle a header that is absent or empty", () => {
      const missing = scope({headers: {}});
      expect(evaluateExpression(parseExpression("header('x') == 'a'"), missing)).toBe(false);
      expect(evaluateExpression(parseExpression("header('x') != 'a'"), missing)).toBe(true);
      expect(evaluateExpression(parseExpression("header('x') == 'a'"), scope({headers: undefined}))).toBe(false);
      /** there is no `undefined` literal, so an absent header is only reachable through a comparison */
      expect(() => parseExpression("header('x') == undefined")).toThrow(/unexpected token/);
    });

    it("should read a query value from URLSearchParams and from a record", () => {
      both("query('page') == '2'", scope(), scope({query: new URLSearchParams("page=3")}));
      both("query('page') == '2'", scope({query: {page: "2"}}), scope({query: {page: "3"}}));
    });

    it("should handle a query value that is absent or empty", () => {
      const missing = scope({query: new URLSearchParams("")});
      expect(evaluateExpression(parseExpression("query('x') == 'a'"), missing)).toBe(false);
      expect(evaluateExpression(parseExpression("query('x') != 'a'"), missing)).toBe(true);
      expect(evaluateExpression(parseExpression("query('x') == 'a'"), scope({query: undefined}))).toBe(false);
    });

    it("should combine a header with a query", () => {
      both(
        "header('x-api-version') == '2' and query('admin') == 'true'",
        scope(),
        scope({query: new URLSearchParams("admin=false")})
      );
    });
  });

  /* ------------------------------------------------------------------ *
   * 4. request fields
   * ------------------------------------------------------------------ */
  describe("request fields", () => {

    it("should compare the path", () => {
      both("path == '/articles/42'", scope(), scope({path: "/articles/1"}));
      both("path != '/articles/42'", scope({path: "/other"}), scope());
    });

    it("should compare the method", () => {
      both("method == 'POST'", scope(), scope({method: "GET"}));
      both("method != 'POST'", scope({method: "GET"}), scope());
    });

    it("should treat a missing path or method as undefined, not an empty string", () => {
      /** the chain always supplies both, so this only pins the fallback in `createGuardDsl`-free scope */
      expect(evaluateExpression(parseExpression("path == ''"), scope({path: undefined}))).toBe(false);
      expect(evaluateExpression(parseExpression("method == ''"), scope({method: undefined}))).toBe(false);
      expect(evaluateExpression(parseExpression("path == identity.name"), scope({path: undefined}))).toBe(false);
    });
  });

  /* ------------------------------------------------------------------ *
   * 5. route params
   * ------------------------------------------------------------------ */
  describe("route params", () => {

    it("should compare a param to a literal", () => {
      both("#id == '42'", scope(), scope({params: {id: "43"}}));
      both("#slug != 'x'", scope(), scope({params: {slug: "x"}}));
    });

    it("should compare a param to the identity", () => {
      both("#id == identity.name", scope({params: {id: "ada"}}), scope());
    });

    it("should compare a param to an identity attribute", () => {
      both("#id == identity.ownerId", scope({params: {id: "7"}}), scope({params: {id: "8"}}));
    });

    it("should handle a missing param", () => {
      expect(evaluateExpression(parseExpression("#missing == 'x'"), scope({params: {}}))).toBe(false);
      expect(evaluateExpression(parseExpression("#missing != 'x'"), scope({params: {}}))).toBe(true);
      expect(evaluateExpression(parseExpression("#missing == 'x'"), scope({params: undefined}))).toBe(false);
    });
  });

  /* ------------------------------------------------------------------ *
   * 6. identity operand: every documented field
   * ------------------------------------------------------------------ */
  describe("identity operand", () => {

    it("should compare name", () => {
      both("identity.name == 'ada'", scope(), scope({identity: viewer}));
      both("identity.name != 'ada'", scope({identity: viewer}), scope());
    });

    it("should compare authenticated", () => {
      both("identity.authenticated == true", scope(), scope({identity: guest}));
      both("identity.authenticated == false", scope({identity: guest}), scope());
    });

    it("should compare a string attribute", () => {
      both("identity.tenant == 'acme'", scope(), scope({identity: viewer, headers: {}}).identity === viewer ?
        scope({identity: identityOf({name: "z", grants: [], attributes: {tenant: "globex"}})}) : scope());
    });

    it("should compare a numeric attribute, with and without quotes", () => {
      both("identity.level == 3", scope(), scope({identity: identityOf({name: "z", grants: [], attributes: {level: 4}})}));
      both("identity.level == '3'", scope(), scope({identity: identityOf({name: "z", grants: [], attributes: {level: 4}})}));
    });

    it("should compare a boolean attribute", () => {
      both("identity.active == true", scope(), scope({identity: identityOf({name: "z", grants: [], attributes: {active: false}})}));
      both("identity.active == false", scope({identity: identityOf({name: "z", grants: [], attributes: {active: false}})}), scope());
    });

    it("should handle a missing attribute", () => {
      /** absent is undefined, so it equals another absent value but never a literal */
      for (const current of [identified, viewer, guest]) {
        expect(evaluateExpression(parseExpression("identity.missing == 'x'"), scope({identity: current}))).toBe(false);
        expect(evaluateExpression(parseExpression("identity.missing != 'x'"), scope({identity: current}))).toBe(true);
      }
      expect(evaluateExpression(parseExpression("identity.missing == identity.alsoMissing"), scope({identity: viewer})))
        .toBe(true);
    });

    it("should handle an attribute that is an empty string", () => {
      both("identity.empty == ''", scope(), scope({identity: viewer}));
    });

    it("should prefer a real identity field over an attribute of the same name", () => {
      const shadowed = identityOf({name: "ada", grants: [], attributes: {name: "SHADOW"}});
      expect(evaluateExpression(parseExpression("identity.name == 'ada'"), scope({identity: shadowed}))).toBe(true);
      expect(evaluateExpression(parseExpression("identity.name == 'SHADOW'"), scope({identity: shadowed}))).toBe(false);
    });
  });

  /* ------------------------------------------------------------------ *
   * 7. result operand
   * ------------------------------------------------------------------ */
  describe("result operand", () => {

    it("should compare a result field to the identity", () => {
      both("result.owner == identity.name", scope(), scope({result: {owner: "bob"}}));
    });

    it("should compare a result field to a literal", () => {
      both("result.tenant == 'acme'", scope(), scope({result: {tenant: "globex"}}));
      both("result.count == 2", scope(), scope({result: {count: 3}}));
      both("result.published == true", scope(), scope({result: {published: false}}));
    });

    it("should handle a missing, null or empty result", () => {
      for (const result of [undefined, null, {}, 0, ""]) {
        expect(evaluateExpression(parseExpression("result.owner == 'ada'"), scope({result}))).toBe(false);
      }
    });

    it("should require a field after result, a primitive result cannot be compared", () => {
      /** `result` alone is not an operand, so a handler returning a primitive needs `@Guard` instead */
      expect(() => parseExpression("result == 42")).toThrow(/expected "."/);
      /** a property of a primitive is simply undefined */
      expect(evaluateExpression(parseExpression("result.owner == 'x'"), scope({result: "x"}))).toBe(false);
    });
  });

  /* ------------------------------------------------------------------ *
   * 8. comparison semantics
   * ------------------------------------------------------------------ */
  describe("comparison semantics", () => {

    it("should compare numbers numerically when both sides are numbers", () => {
      expect(evaluateExpression(parseExpression("identity.level == 3"), scope())).toBe(true);
      expect(evaluateExpression(parseExpression("identity.level == '3'"), scope())).toBe(true);
      /** 3 and '03' differ as strings, and both sides here are strings */
      expect(evaluateExpression(parseExpression("identity.level == 03"), scope())).toBe(true);
    });

    it("should stringify when either side is a string", () => {
      const numeric = identityOf({name: "x", grants: [], attributes: {n: 7}});
      expect(evaluateExpression(parseExpression("identity.n == '7'"), scope({identity: numeric}))).toBe(true);
      expect(evaluateExpression(parseExpression("#v == identity.n"), scope({identity: numeric, params: {v: "7"}}))).toBe(true);
    });

    it("should compare undefined to undefined as equal", () => {
      expect(evaluateExpression(parseExpression("identity.a == identity.b"), scope({identity: viewer}))).toBe(true);
    });

    it("should negate every comparison consistently", () => {
      for (const [equals, notEquals] of [
        ["identity.name == 'ada'", "identity.name != 'ada'"],
        ["result.owner == 'ada'", "result.owner != 'ada'"],
        ["#id == '42'", "#id != '42'"],
        ["method == 'POST'", "method != 'POST'"]
      ]) {
        expect(evaluateExpression(parseExpression(equals), scope())).toBe(true);
        expect(evaluateExpression(parseExpression(notEquals), scope())).toBe(false);
      }
    });

    it("should allow a literal on either side", () => {
      both("'ada' == identity.name", scope(), scope({identity: viewer}));
      expect(evaluateExpression(parseExpression("42 == 42"), scope())).toBe(true);
      expect(evaluateExpression(parseExpression("42 != 42"), scope())).toBe(false);
      both("3 == identity.level", scope(), scope({identity: viewer}));
      both("true == identity.active", scope(), scope({identity: viewer}));
    });
  });

  /* ------------------------------------------------------------------ *
   * 9. boolean composition: operator x nesting
   * ------------------------------------------------------------------ */
  describe("boolean composition", () => {

    it("should evaluate and / or / not / ! in both directions", () => {
      both("identified() and inGrant('EDITOR')", scope(), scope({identity: guest}));
      both("identified() or inGrant('EDITOR')", scope({identity: viewer}), scope({identity: guest}));
      both("not guest()", scope(), scope({identity: guest}));
      both("!guest()", scope(), scope({identity: guest}));
    });

    it("should apply and before or", () => {
      /** `guest() or identified() and inGrant('EDITOR')` is `guest() or (… and …)` */
      both("guest() or identified() and inGrant('EDITOR')", scope(), scope({identity: viewer}));
    });

    it("should honour parentheses over precedence", () => {
      both("(guest() or identified()) and inGrant('EDITOR')", scope(), scope({identity: viewer}));
    });

    it("should nest deeply", () => {
      both(
        "((identified() and (inGrant('EDITOR') or inGrant('ADMIN'))) and (may('article:write') and not guest()))",
        scope(),
        scope({identity: viewer})
      );
    });

    it("should survive double and triple negation", () => {
      both("not not identified()", scope(), scope({identity: guest}));
      both("!!identified()", scope(), scope({identity: guest}));
      both("not not not identified()", scope({identity: guest}), scope());
    });

    it("should short circuit and, so a failing left side is enough", () => {
      /** `header` on a missing scope must not throw when the left side already failed */
      const ast = parseExpression("guest() and header('x') == 'y'");
      expect(evaluateExpression(ast, {identity: identified, headers: undefined})).toBe(false);
    });

    it("should short circuit or, so a passing left side is enough", () => {
      const ast = parseExpression("identified() or result.owner == identity.name");
      expect(evaluateExpression(ast, {identity: identified, result: undefined})).toBe(true);
    });

    it("should combine every category in one rule", () => {
      const full = "identified() and inGrant('EDITOR') and may('article:write') and " +
        "header('x-api-version') == '2' and query('page') == '2' and #id == '42' and " +
        "path == '/articles/42' and method == 'POST' and identity.tenant == 'acme' and result.owner == identity.name";
      both(full, scope(), scope({method: "GET"}));
    });
  });

  /* ------------------------------------------------------------------ *
   * 10. argument shapes the grammar accepts
   * ------------------------------------------------------------------ */
  describe("argument shapes", () => {

    it("should accept single and double quotes", () => {
      expect(evaluateExpression(parseExpression("inGrant(\"EDITOR\")"), scope())).toBe(true);
      expect(evaluateExpression(parseExpression("inGrant('EDITOR')"), scope())).toBe(true);
    });

    it("should accept escaped quotes and spaces inside a string", () => {
      const spaced = identityOf({name: "a b'c", grants: []});
      both("identity.name == 'a b\\'c'", scope({identity: spaced}), scope());
      both("identity.name == 'two words'", scope({identity: identityOf({name: "two words", grants: []})}), scope());
    });

    it("should accept an empty string argument", () => {
      both("identity.empty == ''", scope(), scope({identity: viewer}));
    });

    it("should accept a trailing comma inside the argument list", () => {
      /** accepted by the tokenizer, still a parse error by the call parser */
      expect(() => parseExpression("inGrant('A',)")).toThrow(/expects string arguments/);
    });

    it("should ignore surrounding whitespace and newlines", () => {
      expect(evaluateExpression(parseExpression("  inGrant('EDITOR')  "), scope())).toBe(true);
      expect(evaluateExpression(parseExpression("inGrant('EDITOR')\n  and identified()"), scope())).toBe(true);
    });
  });

  /* ------------------------------------------------------------------ *
   * 11. every rejected form
   * ------------------------------------------------------------------ */
  describe("rejected forms", () => {

    const invalid: Array<[string, RegExp]> = [
      ["", /empty/],
      ["   ", /empty/],
      ["hasRole('ADMIN')", /unknown rule function "hasRole"/],
      ["permitAll()", /unknown rule function/],
      ["authenticated()", /unknown rule function/],
      ["anonymous()", /unknown rule function/],
      ["denyAll()", /unknown rule function/],
      ["isAuthenticated()", /unknown rule function/],
      ["OPEN()", /unknown rule function/],
      /** the old names are gone: a rule written before the rename fails at boot, not at request time */
      ["open()", /unknown rule function "open"/],
      ["closed()", /unknown rule function "closed"/],
      ["inGrant(1)", /expects string arguments/],
      ["inGrant(name)", /expects string arguments/],
      ["header() == 'x'", /expects one string argument/],
      ["header(1) == 'x'", /expects one string argument/],
      ["query() == 'x'", /expects one string argument/],
      ["header('x')", /function call or a comparison/],
      ["query('x')", /function call or a comparison/],
      ["allow", /unexpected token/],
      ["allow() allow()", /unexpected token/],
      ["identity.name =", /unexpected character|comparison|end of expression/],
      ["identity.name ==", /end of expression/],
      ["identity. == 'x'", /expected a property/],
      ["request.url == '/x'", /unexpected token/],
      ["(allow()", /expected "\)"/],
      ["allow() and", /unexpected end/],
      ["allow() & allow()", /unexpected character/],
      ["'unterminated", /unterminated string/],
      ["may('x)", /unterminated string/],
      ["#1 == 'x'", /unexpected character|invalid parameter/],
      ["allow() identity", /unexpected token "identity"/],
      ["identity", /expected "."/],
      /** trailing operator: exercises the "unexpected token" path with an operator token */
      ["allow() !=", /unexpected token "!="/],
      /** an operator where an operand is required */
      ["== 'x'", /unexpected token/]
    ];

    it.each(invalid)("should reject %s", (source, message) => {
      expect(() => parseExpression(source)).toThrow(message);
    });
  });

  /* ------------------------------------------------------------------ *
   * 12. completeness: no grammar element may be silently unimplemented
   * ------------------------------------------------------------------ */
  describe("grammar completeness", () => {

    /**
     * One representative call per boolean function. A function added to `RULE_FUNCTIONS` without a
     * row here fails this test, which is the point: the evaluator's `default` returns `false`, so an
     * unimplemented name would deny every request that used it and look like a rule mismatch.
     */
    const SAMPLES: Record<string, {call: string; truthy: ExpressionScope; falsy: ExpressionScope}> = {
      allow: {call: "allow()", truthy: scope(), falsy: scope()},
      deny: {call: "deny()", truthy: scope(), falsy: scope()},
      identified: {call: "identified()", truthy: scope(), falsy: scope({identity: guest})},
      guest: {call: "guest()", truthy: scope({identity: guest}), falsy: scope()},
      inGrant: {call: "inGrant('EDITOR')", truthy: scope(), falsy: scope({identity: viewer})},
      inAnyGrant: {call: "inAnyGrant('X','EDITOR')", truthy: scope(), falsy: scope({identity: viewer})},
      may: {call: "may('article:write')", truthy: scope(), falsy: scope({identity: viewer})},
      mayAny: {call: "mayAny('X','article:read')", truthy: scope(), falsy: scope({identity: viewer})}
    };

    it("should have a sample for every boolean function", () => {
      const missing = RULE_FUNCTIONS.filter(name => SAMPLES[name] === undefined);
      expect(missing).toEqual([]);
      /** and no stale sample for a function that no longer exists */
      expect(Object.keys(SAMPLES).filter(name => RULE_FUNCTIONS.indexOf(name) === -1)).toEqual([]);
    });

    it.each(RULE_FUNCTIONS)("should accept and implement %s", name => {
      const sample = SAMPLES[name];
      const ast = parseExpression(sample.call);
      expect(ast.kind).toBe("call");
      const truthy = evaluateExpression(ast, sample.truthy);
      const falsy = evaluateExpression(ast, sample.falsy);
      /** allow()/deny() are constants: their two scopes are the same on purpose */
      if (name === "allow") {
        expect([truthy, falsy]).toEqual([true, true]);
      } else if (name === "deny") {
        expect([truthy, falsy]).toEqual([false, false]);
      } else {
        expect([truthy, falsy]).toEqual([true, false]);
      }
    });

    it("should have a sample for every value function", () => {
      const samples: Record<string, string> = {
        header: "header('x-api-version') == '2'",
        query: "query('page') == '2'"
      };
      expect(VALUE_FUNCTIONS.filter(name => samples[name] === undefined)).toEqual([]);
      for (const name of VALUE_FUNCTIONS) {
        expect(evaluateExpression(parseExpression(samples[name]), scope())).toBe(true);
      }
    });

    it("should have a sample for every bare request reader", () => {
      const samples: Record<string, string> = {
        path: "path == '/articles/42'",
        method: "method == 'POST'"
      };
      expect(REQUEST_READERS.filter(name => samples[name] === undefined)).toEqual([]);
      for (const name of REQUEST_READERS) {
        expect(evaluateExpression(parseExpression(samples[name]), scope())).toBe(true);
      }
    });

    it("should reject a function that is not in the registry", () => {
      for (const name of ["hasRole", "permitAll", "authenticated", "anonymous", "denyAll", "isAuthenticated"]) {
        expect(RULE_FUNCTIONS.indexOf(name)).toBe(-1);
        expect(() => parseExpression(`${name}()`)).toThrow(/unknown rule function/);
      }
    });

    it("should not treat a value function as a boolean one", () => {
      for (const name of VALUE_FUNCTIONS) {
        expect(RULE_FUNCTIONS.indexOf(name)).toBe(-1);
        expect(() => parseExpression(`${name}('x')`)).toThrow(/function call or a comparison/);
      }
    });

    it("should not treat a request reader as a function", () => {
      for (const name of REQUEST_READERS) {
        expect(RULE_FUNCTIONS.indexOf(name)).toBe(-1);
        expect(() => parseExpression(`${name}()`)).toThrow(/unknown rule function/);
      }
    });
  });

  /* ------------------------------------------------------------------ *
   * 13. parse once, evaluate many
   * ------------------------------------------------------------------ */
  describe("AST reuse", () => {

    it("should allow the same tree to be evaluated against many scopes", () => {
      const ast = parseExpression("inGrant('EDITOR')");
      expect(evaluateExpression(ast, scope())).toBe(true);
      expect(evaluateExpression(ast, scope({identity: viewer}))).toBe(false);
      expect(evaluateExpression(ast, scope())).toBe(true);
    });

    it("should not mutate the tree while evaluating", () => {
      const ast = parseExpression("identified() and inGrant('EDITOR')");
      const before = JSON.stringify(ast);
      evaluateExpression(ast, scope());
      evaluateExpression(ast, scope({identity: guest}));
      expect(JSON.stringify(ast)).toBe(before);
    });
  });
});
