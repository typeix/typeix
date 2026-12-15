import {createServer, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Controller, GET, pipeServer, RootModule} from "@typeix/resty";
import {SecurityConfiguration} from "../config/security-configuration";
import {parseCookies, serializeCookie} from "./cookies";
import {corsHeaders} from "./cors";
import {csrfCookieHeader, verifyCsrf} from "./csrf";

@Controller({path: "/x"})
class XController {
  @GET()
  read(): object {
    return {ok: true};
  }
}

function call(port: number, path: string, headers: Record<string, string | Array<string>>): Promise<{status: number; headers: any}> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({port, path, headers}, (response: IncomingMessage) => {
      response.resume();
      response.on("end", () => resolve({status: response.statusCode!, headers: response.headers}));
    });
    request.on("error", reject);
    request.end();
  });
}

describe("vary is appended, never overwritten", () => {

  it("should merge with a Vary another layer already set", () => {
    /**
     * The unit form of the rule: the chain must not replace a list a compression or proxy layer
     * produced. Exercised through the preflight handler, which shares the same helper.
     */
    const {answerPreflight} = require("./preflight");
    const headers: Record<string, any> = {vary: "Accept-Encoding"};
    const response: any = {
      statusCode: 0,
      setHeader(name: string, value: any) {
        headers[name.toLowerCase()] = value;
      },
      getHeader(name: string) {
        return headers[name.toLowerCase()];
      },
      end() {
        return undefined;
      }
    };
    const {IncomingMessage: Request, ServerResponse: Response} = require("http");
    const injector: any = {
      /** only the request type is bound, so `getResponse` falls through to the `ServerResponse` slot */
      has: (token: any) => token === Request,
      get: (token: any) => token === Request ? {method: "OPTIONS", headers: {origin: "https://a.test"}} : response
    };
    void Response;
    answerPreflight(injector, {origins: ["https://a.test"]});
    expect(response.statusCode).toBe(204);
    expect(headers.vary).toBe("Accept-Encoding, Origin");
  });

  it("should not duplicate an existing Origin entry", () => {
    const {answerPreflight} = require("./preflight");
    const headers: Record<string, any> = {vary: ["Origin"]};
    const response: any = {
      statusCode: 0,
      setHeader(name: string, value: any) {
        headers[name.toLowerCase()] = value;
      },
      getHeader(name: string) {
        return headers[name.toLowerCase()];
      },
      end() {
        return undefined;
      }
    };
    const {IncomingMessage: Request, ServerResponse: Response} = require("http");
    const injector: any = {
      /** only the request type is bound, so `getResponse` falls through to the `ServerResponse` slot */
      has: (token: any) => token === Request,
      get: (token: any) => token === Request ? {method: "OPTIONS", headers: {origin: "https://a.test"}} : response
    };
    void Response;
    answerPreflight(injector, {origins: ["https://a.test"]});
    expect(headers.vary).toBe("Origin");
  });

  it("should put the headers on a real response", async () => {
    /**
     * Standard behaviour: `Vary` is a list. Writing `Origin` with `setHeader` would drop whatever
     * a compression or proxy layer put there, which is what a cache then keys on.
     */
    @SecurityConfiguration({
      cors: {origins: ["https://app.test"]},
      guards: guards => guards.anyRequest("allow()")
    })
    @RootModule({shared_providers: [], controllers: [XController]})
    class App {
    }
    const server = createServer();
    await pipeServer(server, App);
    await new Promise<void>(resolve => server.listen(0, () => resolve()));
    const port = (server.address() as AddressInfo).port;
    try {
      const response = await call(port, "/x", {origin: "https://app.test", "accept-encoding": "gzip"});
      expect(response.status).toBe(200);
      expect(response.headers["access-control-allow-origin"]).toBe("https://app.test");
      expect(String(response.headers.vary)).toContain("Origin");
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

describe("credentials with a wildcard", () => {

  it("should refuse it at declaration time", () => {
    /**
     * A wildcard plus credentials means "every site may send cookies", which is almost never what
     * anyone means and is refused by browsers when answered literally. Failing at boot names it.
     */
    expect(() => SecurityConfiguration({
      cors: {origins: "*", credentials: true},
      guards: guards => guards.anyRequest("allow()")
    })).toThrow(/origins must be an explicit list when credentials is true/);
  });

  it("should accept a wildcard without credentials", () => {
    expect(() => SecurityConfiguration({
      cors: {origins: "*"},
      guards: guards => guards.anyRequest("allow()")
    })).not.toThrow();
  });

  it("should accept an explicit list with credentials", () => {
    expect(() => SecurityConfiguration({
      cors: {origins: ["https://app.test"], credentials: true},
      guards: guards => guards.anyRequest("allow()")
    })).not.toThrow();
  });
});

describe("repeated request headers", () => {

  it("should read the first value of an array header", () => {
    /** node hands a repeated header over as an array */
    const headers = corsHeaders({origins: "*"}, "https://a.test", "OPTIONS", {
      "access-control-request-headers": ["x-one", "x-two"]
    });
    expect(headers?.["access-control-allow-headers"]).toBe("x-one");
  });

  it("should read an array origin for csrf", () => {
    const token = "a".repeat(64);
    const verdict = verifyCsrf(
      {cookie: {name: "csrf"}},
      {headers: {origin: ["https://api.test", "https://other.test"], host: "api.test", "x-csrf-token": token}, method: "POST"},
      {csrf: token}
    );
    expect(verdict.ok).toBe(true);
  });

  it("should read an array cookie header", () => {
    expect(parseCookies(["a=1", "b=2"] as any)).toEqual({a: "1", b: "2"});
  });
});

describe("cookie and csrf edge cases", () => {

  it("should skip a pair whose name is only whitespace", () => {
    expect(parseCookies("   =1; ok=2")).toEqual({ok: "2"});
  });

  it("should honour an explicit sameSite", () => {
    expect(csrfCookieHeader({cookie: {name: "csrf", sameSite: "none", secure: true}}, "token"))
      .toContain("SameSite=None");
  });

  it("should survive a value that needs no encoding", () => {
    expect(serializeCookie("a", "abc123")).toBe("a=abc123; Path=/; SameSite=Lax");
  });

  it("should answer 404 for a preflight the rule declines with no headers object", async () => {
    /** the default `headers = {}` branch: a rule called without a headers argument */
    const {CorsPreflightRule} = require("./preflight");
    const rule = new CorsPreflightRule();
    (rule as any).config = {handler: () => undefined, injector: undefined};
    expect(await rule.parseRequest({pathname: "/x"} as any, "OPTIONS")).toBeUndefined();
  });
});

describe("a header present with an undefined value", () => {

  it("should treat it as absent for cors", () => {
    /** a proxy or a test double can produce this shape; it must not become the string "undefined" */
    expect(corsHeaders({origins: "*"}, "https://a.test", "OPTIONS", {
      "access-control-request-headers": undefined
    })?.["access-control-allow-headers"]).toBe("content-type, authorization");
  });

  it("should treat it as absent for csrf", () => {
    const token = "a".repeat(64);
    const verdict = verifyCsrf(
      {cookie: {name: "csrf"}},
      {headers: {origin: undefined, host: "api.test", "x-csrf-token": token}, method: "POST"},
      {csrf: token}
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toBe("missing origin");
  });

  it("should not claim a preflight whose origin value is undefined", async () => {
    const {CorsPreflightRule} = require("./preflight");
    const rule = new CorsPreflightRule();
    (rule as any).config = {handler: () => undefined, injector: undefined};
    const claimed = await rule.parseRequest({pathname: "/x"} as any, "OPTIONS", {
      "origin": undefined,
      "access-control-request-method": "POST"
    });
    expect(claimed).toBeUndefined();
  });
});
