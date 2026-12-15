import {createServer, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Controller, GET, POST, pipeServer, RootModule} from "@typeix/resty";
import {createSecurityProviders, SecurityConfiguration} from "../config/security-configuration";
import {answerPreflight, CorsPreflightRule} from "../http/preflight";
import {parseCookies} from "../http/cookies";
import {verifyCsrf} from "../http/csrf";
import {corsHeaders} from "../http/cors";

@Controller({path: "/p"})
class PathController {
  @GET()
  read(): object {
    return {ok: true};
  }

  @POST()
  create(): object {
    return {created: true};
  }
}

function listen(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise(resolve => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
}

function close(server: ReturnType<typeof createServer>): Promise<void> {
  server.closeAllConnections?.();
  return new Promise(resolve => server.close(() => resolve()));
}

function call(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {}
): Promise<{status: number; headers: any; body: any}> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({port, path, method, headers}, (response: IncomingMessage) => {
      const chunks: Array<Buffer> = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({
          status: response.statusCode!,
          headers: response.headers,
          body: text === "" ? undefined : JSON.parse(text)
        });
      });
    });
    request.on("error", reject);
    request.end();
  });
}

describe("preflight registration without a router", () => {

  it("should build a chain when the injector cannot reach a Router", () => {
    /**
     * A hand-built injector has no `Router`. Registering the preflight must be skipped rather than
     * throwing, otherwise a unit test that builds a chain directly could not run.
     */
    const factory: any = createSecurityProviders({
      cors: {origins: "*"},
      guards: builder => builder.anyRequest("allow()")
    });
    const calls: Array<unknown> = [];
    const bare = {
      get: (token: unknown) => {
        calls.push(token);
        return undefined;
      }
    };
    expect(factory(bare)).toBeTruthy();
    /** it asked for the Router and got nothing back */
    expect(calls.length).toBeGreaterThan(0);
  });
});

describe("cors and csrf on a real server", () => {

  it("should leave a plain OPTIONS to the router's 404", async () => {
    @SecurityConfiguration({cors: {origins: "*"}, guards: guards => guards.anyRequest("allow()")})
    @RootModule({shared_providers: [], controllers: [PathController]})
    class App {
    }
    const server = createServer();
    await pipeServer(server, App);
    const port = await listen(server);
    try {
      /** not a preflight: no origin and no requested method, so the rule declines */
      const response = await call(port, "OPTIONS", "/p");
      expect(response.status).toBe(404);
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    } finally {
      await close(server);
    }
  });

  it("should only protect the methods a csrf configuration lists", async () => {
    @SecurityConfiguration({csrf: {methods: ["DELETE"]}, guards: guards => guards.anyRequest("allow()")})
    @RootModule({shared_providers: [], controllers: [PathController]})
    class App {
    }
    const server = createServer();
    await pipeServer(server, App);
    const port = await listen(server);
    try {
      /** POST is not listed, so a cross-origin POST is not refused by the csrf layer */
      const response = await call(port, "POST", "/p", {host: "api.test", origin: "https://evil.test"});
      expect(response.status).toBe(200);
    } finally {
      await close(server);
    }
  });

  it("should use the default method list when none is given", async () => {
    @SecurityConfiguration({csrf: {}, guards: guards => guards.anyRequest("allow()")})
    @RootModule({shared_providers: [], controllers: [PathController]})
    class App {
    }
    const server = createServer();
    await pipeServer(server, App);
    const port = await listen(server);
    try {
      const response = await call(port, "POST", "/p", {host: "api.test", origin: "https://evil.test"});
      expect(response.status).toBe(403);
    } finally {
      await close(server);
    }
  });
});

describe("helper edge cases", () => {

  it("should skip a cookie pair with an empty name", () => {
    expect(parseCookies("=x; ok=1")).toEqual({ok: "1"});
  });

  it("should compare an unparseable referer as it is", () => {
    const token = "a".repeat(64);
    const verdict = verifyCsrf(
      {cookie: {name: "csrf"}, allowedOrigins: ["not-a-url"]},
      {headers: {referer: "not-a-url", host: "api.test", "x-csrf-token": token}, method: "POST"},
      {csrf: token}
    );
    expect(verdict.ok).toBe(true);
  });

  it("should treat a request without a method as safe", () => {
    const token = "a".repeat(64);
    expect(verifyCsrf({cookie: {name: "csrf"}}, {headers: {}}, {csrf: token}).ok).toBe(true);
  });

  it("should read a repeated preflight header", () => {
    const headers = corsHeaders({origins: "*"}, "https://a.test", "OPTIONS", {
      "access-control-request-headers": ["x-one", "x-two"]
    });
    expect(headers?.["access-control-allow-headers"]).toBe("x-one");
  });

  it("should answer when the handler sees no origin", () => {
    /**
     * The rule only claims a real preflight, so this is reached only when a proxy strips the origin
     * after the router matched - answering 404 is the honest result, there is nothing to negotiate.
     */
    const response: any = {
      headers: {} as Record<string, string>,
      statusCode: 0,
      setHeader(name: string, value: string) {
        this.headers[name] = value;
      },
      end() {
        this.ended = true;
      },
      ended: false
    };
    const injector: any = {
      has: (token: unknown) => token === require("http").IncomingMessage,
      get: (token: unknown) => token === require("http").IncomingMessage ? {headers: {}} : response
    };
    answerPreflight(injector, {origins: "*"});
    expect(response.statusCode).toBe(404);
    expect(response.ended).toBe(true);
  });

  it("should expose the rule class", () => {
    expect(typeof CorsPreflightRule).toBe("function");
  });

  it("should claim a preflight and decline anything else", async () => {
    const handler = (): void => undefined;
    const rule = new CorsPreflightRule();
    /** the config arrives by property injection in production, set directly here */
    (rule as any).config = {path: "*", method: "OPTIONS", handler, injector: undefined};
    const claimed = await rule.parseRequest({pathname: "/p"} as any, "OPTIONS", {
      "Origin": "https://a.test",
      "Access-Control-Request-Method": ["POST", "GET"]
    } as any);
    expect(claimed).toBeTruthy();
    expect(claimed?.handler).toBe(handler);
    expect(await rule.parseRequest({pathname: "/p"} as any, "OPTIONS", {})).toBeUndefined();
    expect(await rule.parseRequest({pathname: "/p"} as any, "GET", {
      "origin": "https://a.test",
      "access-control-request-method": "POST"
    })).toBeUndefined();
  });
});
