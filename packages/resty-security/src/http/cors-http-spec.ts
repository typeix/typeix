import {createServer, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Controller, GET, OPTIONS, POST, pipeServer, RootModule} from "@typeix/resty";
import {SecurityConfiguration} from "../config/security-configuration";
import {Identity, identityOf} from "../identity/model";
import {IdentityStore} from "../identity/store";
import {PasswordHasher} from "../identity/password-hasher";
import {DefaultAuthenticator, LoginChecker} from "../identity/checkers";
import {CorsConfig} from "./cors";

@Controller({path: "/articles"})
class ArticlesController {
  @GET()
  list(): object {
    return {articles: []};
  }

  @POST()
  create(): object {
    return {created: true};
  }
}

@Controller({path: "/own"})
class OwnOptionsController {
  @GET()
  read(): object {
    return {ok: true};
  }

  /**
   * An application's own `OPTIONS` handler must keep winning over the preflight rule, which is
   * appended to the router.
   */
  @OPTIONS()
  options(): object {
    return {own: true};
  }
}

const PASSWORD_HASHER: PasswordHasher = {
  hash: async (value: string) => `plain:${value}`,
  verify: async (value: string, stored: string) => stored === `plain:${value}`
};

class Store implements IdentityStore {
  async find(name: string): Promise<Identity | null> {
    return name === "ada" ? identityOf({name, grants: ["ROLE_EDITOR"]}) : null;
  }

  async passwordOf(name: string): Promise<string | null> {
    return name === "ada" ? "plain:secret" : null;
  }
}

interface Response {
  status: number;
  headers: Record<string, string | Array<string> | undefined>;
  body: any;
}

function call(port: number, method: string, path: string, headers: Record<string, string> = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({port, path, method, headers}, (response: IncomingMessage) => {
      const chunks: Array<Buffer> = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({status: response.statusCode!, headers: response.headers, body: text === "" ? undefined : safeJson(text)});
      });
    });
    request.on("error", reject);
    request.end();
  });
}

function safeJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function listen(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise(resolve => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
}

function close(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()));
}

async function withCors(cors: CorsConfig, body: (port: number) => Promise<void>): Promise<void> {
  @SecurityConfiguration({
    cors,
    guards: guards => guards.anyRequest("allow()")
  })
  @RootModule({shared_providers: [], controllers: [ArticlesController]})
  class Application {
  }
  const server = createServer();
  await pipeServer(server, Application);
  const port = await listen(server);
  try {
    await body(port);
  } finally {
    server.closeAllConnections?.();
    await close(server);
  }
}

describe("cors on a real server", () => {

  it("should answer a preflight that has no matching route", async () => {
    /**
     * The whole reason the preflight rule exists: `OPTIONS /articles` matches no `GET` route, so
     * without the rule the router answers 404 before any interceptor runs.
     */
    await withCors({origins: ["https://app.test"]}, async port => {
      const response = await call(port, "OPTIONS", "/articles", {
        origin: "https://app.test",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type"
      });
      expect(response.status).toBe(204);
      expect(response.headers["access-control-allow-origin"]).toBe("https://app.test");
      expect(response.headers["access-control-allow-methods"]).toContain("POST");
      expect(response.headers["access-control-allow-headers"]).toBe("content-type");
      expect(response.headers.vary).toBe("Origin");
    });
  });

  it("should refuse a preflight from a rejected origin", async () => {
    await withCors({origins: ["https://app.test"]}, async port => {
      const response = await call(port, "OPTIONS", "/articles", {
        origin: "https://evil.test",
        "access-control-request-method": "POST"
      });
      expect(response.status).toBe(403);
      /** no allow-origin, which is what makes the browser withhold the response */
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
      expect(response.headers.vary).toBe("Origin");
    });
  });

  it("should answer a preflight for a route that does not exist", async () => {
    await withCors({origins: "*"}, async port => {
      const response = await call(port, "OPTIONS", "/nowhere", {
        origin: "https://any.test",
        "access-control-request-method": "GET"
      });
      expect(response.status).toBe(204);
      expect(response.headers["access-control-allow-origin"]).toBe("*");
    });
  });

  it("should leave a plain OPTIONS without an origin alone", async () => {
    await withCors({origins: "*"}, async port => {
      const response = await call(port, "OPTIONS", "/articles");
      /** not a preflight, and no route either */
      expect(response.status).toBe(404);
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    });
  });

  it("should put the headers on the real response", async () => {
    await withCors({origins: ["https://app.test"]}, async port => {
      const response = await call(port, "GET", "/articles", {origin: "https://app.test"});
      expect(response.status).toBe(200);
      expect(response.body).toEqual({articles: []});
      expect(response.headers["access-control-allow-origin"]).toBe("https://app.test");
    });
  });

  it("should not add headers for a same-origin request", async () => {
    await withCors({origins: ["https://app.test"]}, async port => {
      const response = await call(port, "GET", "/articles");
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    });
  });

  it("should keep the headers on a denial", async () => {
    /** a browser cannot read a 401 without them, so the client sees a network error otherwise */
    const store = new Store();
    @SecurityConfiguration({
      cors: {origins: ["https://app.test"]},
      authenticator: {
        provide: DefaultAuthenticator,
        useFactory: () => new DefaultAuthenticator([new LoginChecker(store, PASSWORD_HASHER)])
      },
      guards: guards => guards.anyRequest("identified()")
    })
    @RootModule({shared_providers: [], controllers: [ArticlesController]})
    class Protected {
    }
    const server = createServer();
    await pipeServer(server, Protected);
    const port = await listen(server);
    try {
      const denied = await call(port, "GET", "/articles", {origin: "https://app.test"});
      expect(denied.status).toBe(401);
      expect(denied.headers["access-control-allow-origin"]).toBe("https://app.test");

      const encoded = Buffer.from("ada:secret").toString("base64");
      const allowed = await call(port, "GET", "/articles", {
        origin: "https://app.test",
        authorization: `Basic ${encoded}`
      });
      expect(allowed.status).toBe(200);
      expect(allowed.headers["access-control-allow-origin"]).toBe("https://app.test");
    } finally {
      server.closeAllConnections?.();
      await close(server);
    }
  });

  it("should let an application's own OPTIONS handler win", async () => {
    /** the preflight rule is appended to the router, so a declared handler is matched first */
    @SecurityConfiguration({
      cors: {origins: ["https://app.test"]},
      guards: guards => guards.anyRequest("allow()")
    })
    @RootModule({shared_providers: [], controllers: [OwnOptionsController]})
    class Own {
    }
    const server = createServer();
    await pipeServer(server, Own);
    const port = await listen(server);
    try {
      /** a plain OPTIONS is not a preflight, so the application's own handler serves it */
      const response = await call(port, "OPTIONS", "/own", {origin: "https://app.test"});
      expect(response.body).toEqual({own: true});
    } finally {
      server.closeAllConnections?.();
      await close(server);
    }
  });

  it("should not break an application without cors", async () => {
    @SecurityConfiguration({guards: guards => guards.anyRequest("allow()")})
    @RootModule({shared_providers: [], controllers: [ArticlesController]})
    class Plain {
    }
    const server = createServer();
    await pipeServer(server, Plain);
    const port = await listen(server);
    try {
      const response = await call(port, "GET", "/articles", {origin: "https://app.test"});
      expect(response.status).toBe(200);
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
      expect(response.headers.vary).toBeUndefined();
    } finally {
      server.closeAllConnections?.();
      await close(server);
    }
  });
});
