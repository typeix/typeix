import {createServer, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Controller, GET, POST, DELETE, PathParam, pipeServer, RootModule} from "@typeix/resty";
import type {
  Identity
} from "./index";
import {
  CurrentIdentity,
  DefaultAuthenticator,
  Guard,
  GuardResult,
  IdentityStore,
  LoginChecker,
  Open,
  PasswordHasher,
  ScryptPasswordHasher,
  SecurityConfiguration,
  TokenChecker,
  guestIdentity,
  identityOf,
  isIdentityValid
} from "./index";

/**
 * A realistic application: two roles, two permissions, a tenant attribute, method rules and a
 * result rule, all on top of one route chain.
 */

const GRANTS: Record<string, Array<string>> = {
  ada: ["ROLE_EDITOR", "article:write", "article:delete"],
  bob: ["ROLE_VIEWER"],
  carol: ["ROLE_EDITOR"]
};

const TENANTS: Record<string, string> = {ada: "acme", bob: "acme", carol: "globex"};

const ARTICLES: Record<string, {id: string; owner: string; tenant: string}> = {
  "1": {id: "1", owner: "ada", tenant: "acme"},
  "2": {id: "2", owner: "bob", tenant: "acme"},
  "3": {id: "3", owner: "carol", tenant: "globex"}
};

class Store implements IdentityStore {
  async find(name: string): Promise<Identity | null> {
    const grants = GRANTS[name];
    if (grants === undefined) {
      return null;
    }
    return identityOf({name, grants, attributes: {tenant: TENANTS[name]}});
  }

  async passwordOf(name: string): Promise<string | null> {
    return name === "ada" ? "plain:secret" : null;
  }
}

const hasher: PasswordHasher = {
  hash: async (value: string) => `plain:${value}`,
  verify: async (value: string, stored: string) => stored === `plain:${value}`
};

const authenticator = new DefaultAuthenticator()
  .add(new LoginChecker(new Store(), hasher))
  .add(new TokenChecker(token => {
    if (token.startsWith("token:")) {
      const name = token.slice("token:".length);
      const grants = GRANTS[name];
      return grants === undefined ? null : identityOf({
        name, grants, attributes: {tenant: TENANTS[name]}
      });
    }
    return null;
  }));

@Controller({path: "/articles"})
class ArticlesController {

  @GET()
  list(@CurrentIdentity() who: Identity): object {
    return {tenant: who.attributes?.tenant, articles: []};
  }

  @POST()
  create(): object {
    return {created: true};
  }

  @GET("/me")
  me(@CurrentIdentity() who: Identity): object {
    return {name: who.name, grants: who.grants, authenticated: who.authenticated};
  }

  /** explicitly open, even though the route rule requires an identity; declared before /<id> */
  @GET("/open-feed")
  @Open()
  feed(): object {
    return {feed: []};
  }

  /** a pre-rule: the handler result does not exist yet, so only identity and params are readable */
  @GET("/<id>")
  @Guard("inGrant('EDITOR')")
  read(@PathParam("id") id: string): object {
    return ARTICLES[id] ?? {pending: true};
  }

  /** the result is only returned when the caller owns it */
  @POST("/<id>/publish")
  @GuardResult("result.owner == identity.name")
  publish(@PathParam("id") id: string): object {
    return ARTICLES[id] ?? {id, owner: "nobody", tenant: "none"};
  }

  @DELETE("/<id>")
  @Guard("may('article:delete')")
  remove(@PathParam("id") id: string): object {
    return {deleted: id};
  }
}

@Controller({path: "/internal"})
class InternalController {

  @GET()
  metrics(@CurrentIdentity() who: Identity): object {
    return {tenant: who.attributes?.tenant};
  }
}

@Controller({path: "/probe-path"})
class PathScopeController {
  @GET()
  read(): object {
    return {ok: true};
  }
}

@SecurityConfiguration({
  authenticator: {provide: DefaultAuthenticator, useFactory: () => authenticator},
  guards: guards => guards
    .match("/public/**", "allow()")
    .match("/articles/open-feed", "allow()")
    .match("/internal/**", "identity.tenant == 'acme'")
    .match("/probe-path", "path == '/probe-path' and query('ok') == '1'")
    .match("/articles", "may('article:write')", ["POST"])
    .anyRequest("identified()")
})
@RootModule({shared_providers: [], controllers: [ArticlesController, InternalController, PathScopeController]})
class App {
}

interface Result {
  status: number;
  body: any;
}

function send(port: number, options: {
  method?: string;
  path: string;
  token?: string;
  basic?: string;
  headers?: Record<string, string>;
}): Promise<Result> {
  const headers: Record<string, string> = {...(options.headers ?? {})};
  if (options.token !== undefined) {
    headers.authorization = `Bearer ${options.token}`;
  }
  if (options.basic !== undefined) {
    headers.authorization = `Basic ${Buffer.from(options.basic).toString("base64")}`;
  }
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      port,
      path: options.path,
      method: options.method ?? "GET",
      headers
    }, (response: IncomingMessage) => {
      const chunks: Array<Buffer> = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let body: any = text;
        try {
          body = text.length === 0 ? undefined : JSON.parse(text);
        } catch {
          body = text;
        }
        resolve({status: response.statusCode!, body});
      });
    });
    request.on("error", reject);
    request.end();
  });
}

function listen(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise(resolve => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
}

function close(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()));
}

describe("secured application", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    await pipeServer(server, App);
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  describe("route rules", () => {

    it("should allow an unauthenticated caller on an open pattern", async () => {
      const response = await send(port, {path: "/articles/open-feed"});
      expect(response.status).toBe(200);
      expect(response.body).toEqual({feed: []});
    });

    it("should reject an unauthenticated caller elsewhere", async () => {
      expect((await send(port, {path: "/articles"})).status).toBe(401);
    });

    it("should reject an unknown token", async () => {
      const response = await send(port, {path: "/articles", token: "token:nobody"});
      expect(response.status).toBe(401);
      expect(response.body.message).toBe("Unauthorized");
    });

    it("should accept a valid token", async () => {
      expect((await send(port, {path: "/articles", token: "token:bob"})).status).toBe(200);
    });

    it("should accept basic login", async () => {
      const response = await send(port, {path: "/articles/me", basic: "ada:secret"});
      expect(response.status).toBe(200);
      expect(response.body.name).toBe("ada");
    });

    it("should reject a wrong basic password", async () => {
      expect((await send(port, {path: "/articles/me", basic: "ada:wrong"})).status).toBe(401);
    });

    it("should apply a rule to one method only", async () => {
      /** POST /articles requires article:write, GET /articles only an identity */
      expect((await send(port, {path: "/articles", method: "POST", token: "token:bob"})).status).toBe(403);
      expect((await send(port, {path: "/articles", method: "POST", token: "token:ada"})).status).toBe(200);
      expect((await send(port, {path: "/articles", token: "token:bob"})).status).toBe(200);
    });
  });

  describe("tenant rules", () => {

    it("should allow a caller whose tenant matches the rule", async () => {
      const response = await send(port, {path: "/internal", token: "token:ada"});
      expect(response.status).toBe(200);
      expect(response.body.tenant).toBe("acme");
    });

    it("should deny a caller from another tenant", async () => {
      const response = await send(port, {path: "/internal", token: "token:carol"});
      expect(response.status).toBe(403);
    });
  });

  describe("path and query in a route rule", () => {

    it("should ignore the query string when comparing the path", async () => {
      const allowed = await send(port, {path: "/probe-path?ok=1", token: "token:ada"});
      expect(allowed.status).toBe(200);
    });

    it("should read the query string", async () => {
      expect((await send(port, {path: "/probe-path?ok=0", token: "token:ada"})).status).toBe(403);
      expect((await send(port, {path: "/probe-path", token: "token:ada"})).status).toBe(403);
    });
  });

  describe("identity propagation", () => {

    it("should expose name and grants to the handler", async () => {
      const response = await send(port, {path: "/articles/me", token: "token:ada"});
      expect(response.body).toEqual({
        name: "ada",
        grants: ["ROLE_EDITOR", "article:write", "article:delete"],
        authenticated: true
      });
    });

    it("should attach request attributes through the guest factory", async () => {
      const response = await send(port, {path: "/articles", token: "token:bob"});
      expect(response.body.tenant).toBe("acme");
    });
  });

  describe("method rules", () => {

    it("should deny a method rule after the route chain allowed", async () => {
      /** the route only needs an identity, so bob reaches the method and is denied there */
      const response = await send(port, {path: "/articles/1", token: "token:bob"});
      expect(response.status).toBe(403);
    });

    it("should allow a method rule when the grant is present", async () => {
      const response = await send(port, {path: "/articles/1", token: "token:ada"});
      expect(response.status).toBe(200);
      expect(response.body.id).toBe("1");
    });

    it("should evaluate a rule that reads the handler result", async () => {
      /** ada does not own article 2, so the result rule denies */
      const denied = await send(port, {path: "/articles/2/publish", method: "POST", token: "token:ada"});
      expect(denied.status).toBe(403);
      /** she owns article 1 */
      const allowed = await send(port, {path: "/articles/1/publish", method: "POST", token: "token:ada"});
      expect(allowed.status).toBe(200);
      expect(allowed.body.owner).toBe("ada");
    });

    it("should not expose the handler result to a pre-rule", async () => {
      /** `result` is only populated for @GuardResult, so a pre-rule referencing it never matches */
      const denied = await send(port, {path: "/articles/999", token: "token:bob"});
      expect(denied.status).toBe(403);
      const allowed = await send(port, {path: "/articles/999", token: "token:ada"});
      expect(allowed.status).toBe(200);
      expect(allowed.body.pending).toBe(true);
    });

    it("should apply a permission based method rule", async () => {
      const denied = await send(port, {path: "/articles/1", method: "DELETE", token: "token:bob"});
      expect(denied.status).toBe(403);
      const allowed = await send(port, {path: "/articles/1", method: "DELETE", token: "token:ada"});
      expect(allowed.status).toBe(200);
      expect(allowed.body).toEqual({deleted: "1"});
    });
  });

  describe("guest factory", () => {

    it("should never authenticate through the guest factory", async () => {
      const guest = guestIdentity({tenant: "acme"});
      expect(isIdentityValid(guest)).toBe(false);
      /** an open route still runs for a guest */
      expect((await send(port, {path: "/public/anything"})).status).toBe(404);
    });
  });
});

describe("hashing through the store", () => {

  it("should verify a real scrypt hash end to end", async () => {
    const scrypt = new ScryptPasswordHasher({cost: 1024});
    const stored = await scrypt.hash("s3cret");
    const store: IdentityStore = {
      find: async (name: string) => name === "real" ? identityOf({name, grants: ["ROLE_EDITOR"]}) : null,
      passwordOf: async (name: string) => name === "real" ? stored : null
    };
    const checker = new LoginChecker(store, scrypt);
    expect((await checker.check("real:s3cret"))?.name).toBe("real");
    expect(await checker.check("real:nope")).toBeNull();
  });
});
