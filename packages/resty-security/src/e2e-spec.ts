import {createServer, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Controller, GET, POST, PathParam, pipeServer, RootModule} from "@typeix/resty";
import type {
  Identity
} from "./index";
import {
  CurrentIdentity,
  DefaultAuthenticator,
  IdentityStore,
  LoginChecker,
  PasswordHasher,
  SecurityConfiguration,
  TokenChecker,
  identityOf,
  readGuardRule
} from "./index";
import {buildGuards as createGuardBuilder} from "./guard/builder";
import {evaluateExpression} from "./expression/evaluate";

const PASSWORD_HASHER: PasswordHasher = {
  hash: async (value: string) => `plain:${value}`,
  verify: async (value: string, stored: string) => stored === `plain:${value}`
};

class MemoryStore implements IdentityStore {
  async find(name: string): Promise<Identity | null> {
    if (name !== "ada") {
      return null;
    }
    return identityOf({name: "ada", grants: ["ROLE_EDITOR", "article:write"]});
  }

  async passwordOf(name: string): Promise<string | null> {
    return name === "ada" ? "plain:secret" : null;
  }
}

const authenticator = new DefaultAuthenticator()
  .add(new LoginChecker(new MemoryStore(), PASSWORD_HASHER))
  .add(new TokenChecker(token => {
    if (token === "valid-editor") {
      return identityOf({name: "ada", grants: ["ROLE_EDITOR", "article:write"]});
    }
    if (token === "valid-viewer") {
      return identityOf({name: "bob", grants: ["ROLE_VIEWER"]});
    }
    return null;
  }));

@Controller({path: "/articles"})
class ArticlesController {

  @GET()
  list(): object {
    return {articles: []};
  }

  @GET("/me")
  me(@CurrentIdentity() who: Identity): object {
    return {name: who.name, authenticated: who.authenticated};
  }

  @GET("/<id>")
  read(@PathParam("id") id: string): object {
    return {id};
  }

  @POST()
  create(): object {
    return {created: true};
  }
}

@Controller({path: "/health"})
class HealthController {
  @GET()
  check(): object {
    return {status: "ok"};
  }
}

@SecurityConfiguration({
  authenticator: {provide: DefaultAuthenticator, useFactory: () => authenticator},
  guards: guards => guards
    .match("/health", "allow()")
    .match("/articles", "may('article:write')", ["POST"])
    .match("/articles/me", "identified()")
    .match("/articles/<id>", "#id == 'public' or inGrant('EDITOR')")
    .anyRequest("identified()")
})
@RootModule({shared_providers: [], controllers: [ArticlesController, HealthController]})
class SecuredApp {
}

@RootModule({shared_providers: [], controllers: [HealthController]})
class OpenApp {
}

interface Result {
  status: number;
  body: any;
}

function send(port: number, options: {method?: string; path: string; headers?: any}): Promise<Result> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      port,
      path: options.path,
      method: options.method ?? "GET",
      headers: options.headers ?? {}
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

describe("SecurityConfiguration", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    /** no options: the chain comes from the decorator through root module metadata */
    await pipeServer(server, SecuredApp);
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should allow an open route without a credential", async () => {
    const response = await send(port, {path: "/health"});
    expect(response.status).toBe(200);
    expect(response.body).toEqual({status: "ok"});
  });

  it("should answer 401 for a protected route without a credential", async () => {
    const response = await send(port, {path: "/articles"});
    expect(response.status).toBe(401);
    expect(JSON.stringify(response.body)).toContain("Unauthorized");
  });

  it("should answer 403 for a credential without the required grant", async () => {
    const response = await send(port, {
      path: "/articles",
      method: "POST",
      headers: {authorization: "Bearer valid-viewer"}
    });
    expect(response.status).toBe(403);
  });

  it("should allow a route when the grant is present", async () => {
    const response = await send(port, {
      path: "/articles",
      method: "POST",
      headers: {authorization: "Bearer valid-editor"}
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({created: true});
  });

  it("should allow a GET on the same pattern that is restricted for POST", async () => {
    const response = await send(port, {
      path: "/articles",
      headers: {authorization: "Bearer valid-viewer"}
    });
    expect(response.status).toBe(200);
  });

  it("should apply a per route param rule", async () => {
    const anonymous = await send(port, {
      path: "/articles/public",
      headers: {authorization: "Bearer valid-viewer"}
    });
    expect(anonymous.status).toBe(200);
    const denied = await send(port, {
      path: "/articles/42",
      headers: {authorization: "Bearer valid-viewer"}
    });
    expect(denied.status).toBe(403);
    const allowed = await send(port, {
      path: "/articles/42",
      headers: {authorization: "Bearer valid-editor"}
    });
    expect(allowed.status).toBe(200);
  });

  it("should inject the identity into the handler", async () => {
    const response = await send(port, {
      path: "/articles/me",
      headers: {authorization: "Bearer valid-editor"}
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({name: "ada", authenticated: true});
  });

  it("should authenticate a basic login", async () => {
    const encoded = Buffer.from("ada:secret").toString("base64");
    const ok = await send(port, {
      path: "/articles/me",
      headers: {authorization: `Basic ${encoded}`}
    });
    expect(ok.status).toBe(200);
    expect(ok.body.name).toBe("ada");

    const wrong = Buffer.from("ada:nope").toString("base64");
    const denied = await send(port, {
      path: "/articles/me",
      headers: {authorization: `Basic ${wrong}`}
    });
    expect(denied.status).toBe(401);
  });

  it("should reject a malformed authorization header", async () => {
    const response = await send(port, {
      path: "/articles/me",
      headers: {authorization: "NotAScheme xyz"}
    });
    expect(response.status).toBe(401);
  });

  it("should leave an app without @SecurityConfiguration untouched", async () => {
    const plainServer = createServer();
    await pipeServer(plainServer, OpenApp);
    const plainPort = await listen(plainServer);
    const response = await send(plainPort, {path: "/health"});
    expect(response.status).toBe(200);
    await close(plainServer);
  });

  it("should refuse a configuration without guards", () => {
    expect(() => SecurityConfiguration({} as any)).toThrow(/guards is required/);
  });

  it("should fail at declaration time on an invalid rule", () => {
    expect(() => SecurityConfiguration({
      guards: guards => guards.match("/x", "hasRole('ADMIN')")
    })).toThrow(/unknown rule function/);
  });

  it("should reject an unknown function at declaration time", () => {
    /** the parser is the boot time validation: an unknown function never reaches a request */
    const guards = createGuardBuilder(builder => builder.match("/x", "allow()"));
    expect(guards.getRules().length).toBe(1);
    expect(() => createGuardBuilder(builder => builder.match("/x", "hasRole('ADMIN')")))
      .toThrow(/unknown rule function/);
  });
});

describe("method rules", () => {

  it("should reject a non function rule at decoration time", () => {
    /** a lambda cannot be malformed, but a string passed by mistake must fail immediately */
    expect(() => require("./index").Guard("permitAll()")).toThrow(/unknown rule function/);
  });

  it("should expose a callable rule for a method", () => {
    const {Guard, getAllMetadataForTarget} = require("./index");
    const metadata = require("@typeix/metadata");
    class Sample {
      handler(): void {
        return undefined;
      }
    }
    Guard("inGrant('EDITOR')")(Sample.prototype, "handler", Object.getOwnPropertyDescriptor(Sample.prototype, "handler"));
    const rule = readGuardRule(metadata.getAllMetadataForTarget(Sample), "handler");
    expect(rule?.source).toBe("inGrant('EDITOR')");
    /** the expression was parsed once, so a request only evaluates it */
    expect(evaluateExpression(rule!.expression, {
      identity: identityOf({name: "ada", grants: ["ROLE_EDITOR"]})
    })).toBe(true);
  });
});
