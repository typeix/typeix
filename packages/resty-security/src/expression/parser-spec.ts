import {parseExpression} from "./parser";
import {evaluateExpression} from "./evaluate";
import {guestIdentity, identityOf} from "../identity/model";

const editor = identityOf({name: "ada", grants: ["ROLE_EDITOR", "article:write"], attributes: {tenant: "acme"}});
const plain = identityOf({name: "bob", grants: ["ROLE_VIEWER"]});

describe("rule expressions", () => {

  it("should evaluate the simple calls", () => {
    expect(evaluateExpression(parseExpression("allow()"), {identity: guestIdentity()})).toBe(true);
    expect(evaluateExpression(parseExpression("deny()"), {identity: editor})).toBe(false);
    expect(evaluateExpression(parseExpression("identified()"), {identity: editor})).toBe(true);
    expect(evaluateExpression(parseExpression("identified()"), {identity: guestIdentity()})).toBe(false);
    expect(evaluateExpression(parseExpression("guest()"), {identity: guestIdentity()})).toBe(true);
    expect(evaluateExpression(parseExpression("guest()"), {identity: editor})).toBe(false);
  });

  it("should match roles through the prefix", () => {
    expect(evaluateExpression(parseExpression("inGrant('EDITOR')"), {identity: editor})).toBe(true);
    expect(evaluateExpression(parseExpression("inGrant('ADMIN')"), {identity: editor})).toBe(false);
    expect(evaluateExpression(parseExpression("inAnyGrant('ADMIN','EDITOR')"), {identity: editor})).toBe(true);
  });

  it("should accept a custom role prefix", () => {
    const custom = identityOf({name: "x", grants: ["ROLE:ADMIN"]});
    expect(evaluateExpression(parseExpression("inGrant('ADMIN')"), {identity: custom, rolePrefix: "ROLE:"}))
      .toBe(true);
    expect(evaluateExpression(parseExpression("inGrant('ADMIN')"), {identity: custom})).toBe(false);
  });

  it("should match permissions", () => {
    expect(evaluateExpression(parseExpression("may('article:write')"), {identity: editor})).toBe(true);
    expect(evaluateExpression(parseExpression("may('article:delete')"), {identity: editor})).toBe(false);
    expect(evaluateExpression(parseExpression("mayAny('a','article:write')"), {identity: editor})).toBe(true);
  });

  it("should combine with and, or and not", () => {
    expect(evaluateExpression(parseExpression("inGrant('EDITOR') and may('article:write')"), {identity: editor}))
      .toBe(true);
    expect(evaluateExpression(parseExpression("inGrant('EDITOR') and may('nope')"), {identity: editor}))
      .toBe(false);
    expect(evaluateExpression(parseExpression("inGrant('ADMIN') or inGrant('VIEWER')"), {identity: plain}))
      .toBe(true);
    expect(evaluateExpression(parseExpression("not guest()"), {identity: editor})).toBe(true);
    expect(evaluateExpression(parseExpression("!guest()"), {identity: editor})).toBe(true);
  });

  it("should respect parentheses", () => {
    const expression = "may('article:write') and (may('x') or inGrant('EDITOR'))";
    expect(evaluateExpression(parseExpression(expression), {identity: editor})).toBe(true);
    expect(evaluateExpression(parseExpression("may('article:write') and (may('x') or inGrant('ADMIN'))"),
      {identity: editor})).toBe(false);
  });

  it("should compare identity properties", () => {
    expect(evaluateExpression(parseExpression("identity.name == 'ada'"), {identity: editor})).toBe(true);
    expect(evaluateExpression(parseExpression("identity.name != 'ada'"), {identity: editor})).toBe(false);
    expect(evaluateExpression(parseExpression("identity.authenticated == true"), {identity: editor})).toBe(true);
  });

  it("should compare attributes through the shorthand path", () => {
    expect(evaluateExpression(parseExpression("identity.tenant == 'acme'"), {identity: editor})).toBe(true);
    expect(evaluateExpression(parseExpression("identity.tenant == 'other'"), {identity: editor})).toBe(false);
  });

  it("should compare a route param", () => {
    const expression = parseExpression("#id == identity.name");
    expect(evaluateExpression(expression, {identity: editor, params: {id: "ada"}})).toBe(true);
    expect(evaluateExpression(expression, {identity: editor, params: {id: "bob"}})).toBe(false);
  });

  it("should compare a number param to a string attribute", () => {
    const identity = identityOf({name: "x", grants: [], attributes: {ownerId: 7}});
    expect(evaluateExpression(parseExpression("#id == identity.ownerId"), {identity, params: {id: "7"}}))
      .toBe(true);
  });

  it("should compare the handler result", () => {
    const expression = parseExpression("result.owner == identity.name");
    expect(evaluateExpression(expression, {identity: editor, result: {owner: "ada"}})).toBe(true);
    expect(evaluateExpression(expression, {identity: editor, result: {owner: "bob"}})).toBe(false);
  });

  it("should compare a header case insensitively", () => {
    const expression = parseExpression("header('x-api-version') == '2'");
    expect(evaluateExpression(expression, {identity: editor, headers: {"x-api-version": "2"}})).toBe(true);
    expect(evaluateExpression(expression, {identity: editor, headers: {"X-Api-Version": "2"}})).toBe(true);
    expect(evaluateExpression(expression, {identity: editor, headers: {"x-api-version": "1"}})).toBe(false);
  });

  it("should take the first value of a repeated header", () => {
    const expression = parseExpression("header('accept') == 'text/html'");
    expect(evaluateExpression(expression, {identity: editor, headers: {accept: ["text/html", "application/json"]}}))
      .toBe(true);
  });

  it("should compare a query value from URLSearchParams and from a record", () => {
    const expression = parseExpression("query('page') == '2'");
    expect(evaluateExpression(expression, {identity: editor, query: new URLSearchParams("page=2")})).toBe(true);
    expect(evaluateExpression(expression, {identity: editor, query: {page: "2"}})).toBe(true);
    expect(evaluateExpression(expression, {identity: editor, query: {page: "3"}})).toBe(false);
  });

  it("should compare the request path and method", () => {
    expect(evaluateExpression(parseExpression("path == '/articles/1'"), {
      identity: editor, path: "/articles/1"
    })).toBe(true);
    expect(evaluateExpression(parseExpression("method == 'POST'"), {identity: editor, method: "POST"})).toBe(true);
    expect(evaluateExpression(parseExpression("method != 'GET'"), {identity: editor, method: "POST"})).toBe(true);
  });

  it("should read a missing header, query or param as undefined", () => {
    expect(evaluateExpression(parseExpression("header('missing') == 'x'"), {identity: editor, headers: {}}))
      .toBe(false);
    expect(evaluateExpression(parseExpression("header('missing') != 'x'"), {identity: editor})).toBe(true);
    expect(evaluateExpression(parseExpression("query('missing') == 'x'"), {identity: editor})).toBe(false);
    expect(evaluateExpression(parseExpression("#missing == 'x'"), {identity: editor})).toBe(false);
  });

  it("should survive a null result", () => {
    const expression = parseExpression("result.owner == identity.name");
    expect(evaluateExpression(expression, {identity: editor, result: null})).toBe(false);
    expect(evaluateExpression(expression, {identity: editor, result: undefined})).toBe(false);
    expect(evaluateExpression(expression, {identity: editor, result: {}})).toBe(false);
  });

  it("should prefer an own field over an attribute with the same name", () => {
    const expression = parseExpression("result.name == 'record'");
    expect(evaluateExpression(expression, {
      identity: editor,
      result: {name: "record", attributes: {name: "attribute"}}
    })).toBe(true);
  });

  it("should treat true and false as literals", () => {
    const identity = identityOf({name: "x", grants: [], attributes: {active: true, level: 3}});
    expect(evaluateExpression(parseExpression("identity.active == true"), {identity})).toBe(true);
    expect(evaluateExpression(parseExpression("identity.active == false"), {identity})).toBe(false);
    expect(evaluateExpression(parseExpression("identity.level == 3"), {identity})).toBe(true);
  });

  it("should allow a literal on the left of a comparison", () => {
    expect(evaluateExpression(parseExpression("'ada' == identity.name"), {identity: editor})).toBe(true);
    expect(evaluateExpression(parseExpression("'bob' != identity.name"), {identity: editor})).toBe(true);
  });

  it("should accept both quote styles and escaped quotes", () => {
    expect(evaluateExpression(parseExpression("inGrant(\"EDITOR\")"), {identity: editor})).toBe(true);
    const identity = identityOf({name: "o'brien", grants: []});
    expect(evaluateExpression(parseExpression("identity.name == 'o\\'brien'"), {identity})).toBe(true);
  });

  it("should chain several clauses and respect precedence", () => {
    expect(evaluateExpression(parseExpression(
      "identified() and inGrant('EDITOR') and identity.tenant == 'acme'"
    ), {identity: editor})).toBe(true);
    /** `a or b and c` is `a or (b and c)` */
    expect(evaluateExpression(parseExpression("inGrant('ADMIN') or inGrant('EDITOR') and may('nothing')"),
      {identity: editor})).toBe(false);
  });

  it("should nest not", () => {
    expect(evaluateExpression(parseExpression("not not identified()"), {identity: editor})).toBe(true);
    expect(evaluateExpression(parseExpression("not (identified() and inGrant('ADMIN'))"), {identity: editor}))
      .toBe(true);
    expect(evaluateExpression(parseExpression("!!guest()"), {identity: editor})).toBe(false);
  });

  describe("rejects", () => {

    it("an unknown function", () => {
      expect(() => parseExpression("hasRole('ADMIN')")).toThrow(/unknown rule function "hasRole"/);
      expect(() => parseExpression("permitAll()")).toThrow(/unknown rule function/);
      expect(() => parseExpression("body('x') == 'y'")).toThrow(/unknown rule function "body"/);
    });

    it("an unterminated string", () => {
      expect(() => parseExpression("may('x)")).toThrow(/unterminated string/);
    });

    it("unbalanced parentheses", () => {
      expect(() => parseExpression("(allow()")).toThrow(/expected "\)"/);
      expect(() => parseExpression("allow() and (inGrant('A')")).toThrow(/expected "\)"/);
    });

    it("an empty rule", () => {
      expect(() => parseExpression("")).toThrow(/empty/);
      expect(() => parseExpression("   ")).toThrow(/empty/);
      expect(() => parseExpression(undefined as any)).toThrow(/empty/);
    });

    it("a bare function name", () => {
      expect(() => parseExpression("allow")).toThrow(/unexpected token/);
    });

    it("a trailing token", () => {
      expect(() => parseExpression("allow() allow()")).toThrow(/unexpected token/);
    });

    it("a non string argument", () => {
      expect(() => parseExpression("inGrant(1)")).toThrow(/expects string arguments/);
      expect(() => parseExpression("inGrant('A',)")).toThrow(/expects string arguments/);
    });

    it("a value function without a comparison", () => {
      expect(() => parseExpression("header('x')")).toThrow(/function call or a comparison/);
    });

    it("a value function without an argument", () => {
      expect(() => parseExpression("header() == 'x'")).toThrow(/expects one string argument/);
      expect(() => parseExpression("query(1) == 'x'")).toThrow(/expects one string argument/);
    });

    it("an incomplete comparison", () => {
      expect(() => parseExpression("identity.name ==")).toThrow(/end of expression/);
      expect(() => parseExpression("identity.name = 'ada'")).toThrow(/unexpected character|comparison/);
      expect(() => parseExpression("identity.name == 'a' identity.name == 'b'")).toThrow(/unexpected token/);
    });

    it("a property access without a name", () => {
      expect(() => parseExpression("identity. == 'x'")).toThrow(/expected a property/);
    });

    it("an unknown property root", () => {
      expect(() => parseExpression("request.url == '/x'")).toThrow(/unexpected token/);
    });

    it("an unsupported character", () => {
      expect(() => parseExpression("allow() & allow()")).toThrow(/unexpected character/);
      expect(() => parseExpression("#1 == 'x'")).toThrow(/unexpected character|invalid parameter/);
    });

    it("a dangling operator", () => {
      expect(() => parseExpression("allow() and")).toThrow(/unexpected end/);
    });

    it("a call with no arguments where the grammar allows none", () => {
      /** allowed by the grammar, and it never matches, which is the safe direction */
      expect(evaluateExpression(parseExpression("inGrant()"), {identity: editor})).toBe(false);
    });
  });

  it("should parse once and be reusable", () => {
    /** the whole point of the parser strategy: one parse, many evaluations */
    const expression = parseExpression("inGrant('EDITOR')");
    expect(evaluateExpression(expression, {identity: editor})).toBe(true);
    expect(evaluateExpression(expression, {identity: editor})).toBe(true);
    expect(evaluateExpression(expression, {identity: plain})).toBe(false);
  });
});
