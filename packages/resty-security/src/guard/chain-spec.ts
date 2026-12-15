import {Injector} from "@typeix/di";
import {IncomingMessage, ServerResponse} from "http";
import {GuardChain} from "./chain";
import {buildGuards} from "./builder";
import {DefaultAuthenticator, TokenChecker} from "../identity/checkers";
import {identityOf, guestIdentity} from "../identity/model";
import {IDENTITY_CONTEXT} from "../identity/context";

function requestOf(headers: Record<string, any> = {}, url = "/private", method = "GET") {
  return {headers, url, method} as any;
}

function methodOf(headers: Record<string, any> = {}, url = "/private", method = "GET", params: any = {}) {
  const injector = new Injector();
  const response: any = {statusCode: 200, setHeader: () => undefined};
  injector.set(IncomingMessage, requestOf(headers, url, method));
  injector.set(ServerResponse, response);
  return {
    injector,
    response,
    request: requestOf(headers, url, method),
    method: {
      invoke: () => "ok",
      invokeWithArgs: () => "ok",
      transform: (data: any) => data,
      handler: () => "handled",
      injector,
      route: {path: url, method, params},
      request: requestOf(headers, url, method),
      response,
      args: {}
    } as any
  };
}

const authenticator = new DefaultAuthenticator()
  .add(new TokenChecker(token => token === "good"
    ? identityOf({name: "ada", grants: ["ROLE_EDITOR"]})
    : null));

function chainOf(overrides: any = {}) {
  return new GuardChain({
    guards: buildGuards(builder => builder.anyRequest("identified()")),
    authenticator,
    ...overrides
  });
}

describe("GuardChain", () => {

  it("should allow a handler when the rule passes", async () => {
    const chain = chainOf();
    const {method} = methodOf({authorization: "Bearer good"});
    expect(await chain.invoke(method)).toBe("handled");
  });

  it("should key the guard decision by the resolved route rule and cache it", async () => {
    const guards = buildGuards(builder => builder
      .match("/public", "allow()")
      .anyRequest("identified()"));
    const chain = chainOf({guards});
    const routeRule = {};
    const first = methodOf({}, "/public");
    (first.method.route as any).rule = routeRule;
    const forRoute = jest.spyOn(guards, "allowsForRoute");
    expect(await chain.invoke(first.method)).toBe("handled");
    expect(forRoute).toHaveBeenCalledWith(routeRule, expect.any(Object), expect.any(Object));

    const ruleFor = jest.spyOn(guards, "ruleFor");
    const second = methodOf({}, "/public");
    (second.method.route as any).rule = routeRule;
    expect(await chain.invoke(second.method)).toBe("handled");
    expect(ruleFor).not.toHaveBeenCalled();
  });

  it("should return 401 when nothing authenticated", async () => {
    const chain = chainOf();
    const {method, response} = methodOf();
    expect(await chain.invoke(method)).toEqual({message: "Unauthorized", statusCode: 401});
    expect(response.statusCode).toBe(401);
  });

  it("should return 403 when the identity lacks the grant", async () => {
    const chain = chainOf({guards: buildGuards(builder => builder.anyRequest("inGrant('ADMIN')"))});
    const {method, response} = methodOf({authorization: "Bearer good"});
    expect(await chain.invoke(method)).toEqual({message: "Forbidden", statusCode: 403});
    expect(response.statusCode).toBe(403);
  });

  it("should use custom messages", async () => {
    const chain = chainOf({challengeMessage: "Who are you", denialMessage: "Nope"});
    const unauth = methodOf();
    expect((await chain.invoke(unauth.method)).message).toBe("Who are you");

    const denied = chainOf({
      guards: buildGuards(builder => builder.anyRequest("deny()")),
      denialMessage: "Nope"
    });
    const {method} = methodOf({authorization: "Bearer good"});
    expect((await denied.invoke(method)).message).toBe("Nope");
  });

  it("should read a custom token header and prefix", async () => {
    const chain = chainOf({tokenHeader: "x-api-key", tokenPrefix: "Token"});
    const {method} = methodOf({"x-api-key": "Token good"});
    expect(await chain.invoke(method)).toBe("handled");
  });

  it("should ignore a header with the wrong prefix", async () => {
    const chain = chainOf({tokenPrefix: "Token"});
    const {method} = methodOf({authorization: "Bearer good"});
    expect((await chain.invoke(method)).statusCode).toBe(401);
  });

  it("should accept a header delivered as an array", async () => {
    const chain = chainOf();
    const {method} = methodOf({authorization: ["Bearer good"]});
    expect(await chain.invoke(method)).toBe("handled");
  });

  it("should read a lower case header name", async () => {
    const chain = chainOf();
    const {method} = methodOf({Authorization: "Bearer good"});
    expect(await chain.invoke(method)).toBe("handled");
  });

  it("should fall back to the guest factory", async () => {
    const chain = chainOf({
      guards: buildGuards(builder => builder.anyRequest("guest() and identity.tenant == 'acme'")),
      guestFactory: () => guestIdentity({tenant: "acme"})
    });
    const {method} = methodOf();
    expect(await chain.invoke(method)).toBe("handled");
  });

  it("should reuse an existing identity context", async () => {
    const chain = chainOf({guards: buildGuards(builder => builder.anyRequest("identified()"))});
    const {method, injector} = methodOf({authorization: "Bearer good"});
    const existing = new (require("../identity/context").IdentityContext)();
    injector.set(IDENTITY_CONTEXT, existing);
    await chain.invoke(method);
    expect(existing.identity.name).toBe("ada");
  });

  it("should hand a basic credential to a login checker only", async () => {
    /** a token checker must not see it: the decoded value is a login, not a bearer token */
    const chain = chainOf();
    const encoded = Buffer.from("ada:secret").toString("base64");
    const {method} = methodOf({authorization: `Basic ${encoded}`});
    expect((await chain.invoke(method)).statusCode).toBe(401);

    const login = new DefaultAuthenticator().add({
      supports: (kind: string) => kind === "login",
      check: async (value: string) => value === "ada:secret" ? identityOf({name: "ada"}) : null
    });
    const withLogin = new GuardChain({
      guards: buildGuards(builder => builder.anyRequest("identified()")),
      authenticator: login
    });
    const {method: method2} = methodOf({authorization: `Basic ${encoded}`});
    expect(await withLogin.invoke(method2)).toBe("handled");
  });

  it("should ignore a basic header that is not base64 of name:password", async () => {
    const chain = chainOf();
    const encoded = Buffer.from("nocolon").toString("base64");
    const {method} = methodOf({authorization: `Basic ${encoded}`});
    expect((await chain.invoke(method)).statusCode).toBe(401);
  });

  it("should treat a request without headers as a guest", async () => {
    const chain = chainOf();
    const injector = new Injector();
    const response: any = {statusCode: 200, setHeader: () => undefined};
    injector.set(IncomingMessage, {url: "/private", method: "GET"} as any);
    injector.set(ServerResponse, response);
    const method: any = {
      invoke: () => "ok",
      invokeWithArgs: () => "ok",
      transform: (data: any) => data,
      handler: () => "handled",
      injector,
      route: {path: "/private", method: "GET", params: {}},
      args: {}
    };
    expect((await chain.invoke(method)).statusCode).toBe(401);
  });

  it("should rethrow an error that is not a router denial", async () => {
    /** only a RouterError is turned into a response, anything else keeps propagating */
    const chain = chainOf();
    const {method, injector} = methodOf({authorization: "Bearer good"});
    method.handler = () => {
      throw new Error("boom");
    };
    await expect(chain.invoke(method)).rejects.toThrow("boom");
  });

  it("should translate a router denial thrown by the handler", async () => {
    const {RouterError} = require("@typeix/resty");
    const chain = chainOf();
    const {method} = methodOf({authorization: "Bearer good"});
    method.handler = () => {
      throw new RouterError("Forbidden: rule", 403);
    };
    const result = await chain.invoke(method);
    expect(result).toEqual({message: "Forbidden: rule", statusCode: 403});
  });

  it("should treat an empty bearer token as no credential", async () => {
    /** "Bearer " with nothing after it is not a token */
    const chain = chainOf();
    const {method} = methodOf({authorization: "Bearer "});
    expect((await chain.invoke(method)).statusCode).toBe(401);
  });

  it("should fall back to the route when the request has no url or method", async () => {
    /** a request object without url/method must not break the decision */
    const chain = chainOf();
    const injector = new Injector();
    const response: any = {statusCode: 200, setHeader: () => undefined};
    injector.set(IncomingMessage, {headers: {authorization: "Bearer good"}} as any);
    injector.set(ServerResponse, response);
    const method: any = {
      invoke: () => "ok",
      invokeWithArgs: () => "ok",
      transform: (data: any) => data,
      handler: () => "handled",
      injector,
      route: {path: "/private", method: "GET", params: {}, headers: {authorization: "Bearer good"}}
    };
    expect(await chain.invoke(method)).toBe("handled");
  });

  it("should work without an authenticator, every caller is a guest", async () => {
    const noAuth = new GuardChain({
      guards: buildGuards(builder => builder
        .match("/open", "allow()")
        .anyRequest("identified()"))
    });
    const open = methodOf({}, "/open");
    expect(await noAuth.invoke(open.method)).toBe("handled");
    const closed = methodOf({authorization: "Bearer good"}, "/private");
    expect((await noAuth.invoke(closed.method)).statusCode).toBe(401);
  });

  it("should ignore a non http credential header", async () => {
    const chain = chainOf();
    const {method} = methodOf({authorization: "Digest xyz"});
    expect((await chain.invoke(method)).statusCode).toBe(401);
  });

  it("should match the path without its query string", async () => {
    const chain = new GuardChain({
      guards: buildGuards(builder => builder.anyRequest("path == '/private'")),
      authenticator
    });
    const {method} = methodOf({authorization: "Bearer good"}, "/private?page=2");
    expect(await chain.invoke(method)).toBe("handled");
  });

  it("should fall back to the route path when the route has no parsed url", async () => {
    const chain = new GuardChain({
      guards: buildGuards(builder => builder.anyRequest("path == '/private'")),
      authenticator
    });
    const {method} = methodOf({authorization: "Bearer good"}, "/private");
    /** a custom rule may resolve a route outside the router, so `url` can be absent */
    delete (method.route as any).url;
    expect(await chain.invoke(method)).toBe("handled");
  });
});
