import {createServer, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Controller, GET, PathParam, pipeServer, RootModule} from "@typeix/resty";
import {DefaultAuthenticator, Guard, GuardResult, SecurityConfiguration, TokenChecker, identityOf} from "../index";

const authenticator = {
  provide: DefaultAuthenticator,
  useFactory: () => new DefaultAuthenticator([
    new TokenChecker(token => token === "t" ? identityOf({name: "ada", grants: ["ROLE_EDITOR"]}) : null)
  ])
};

@Controller({path: "/scope"})
class ScopeController {
  /** distinct first segments, so no route can shadow another */
  @GET("/header/x")
  @Guard("header('x-probe') == 'yes'")
  byHeader(): object {
    return {byHeader: true};
  }

  @GET("/query/x")
  @Guard("query('probe') == 'yes'")
  byQuery(): object {
    return {byQuery: true};
  }

  @GET("/path/x")
  @Guard("path == '/scope/path/x'")
  byPath(): object {
    return {byPath: true};
  }

  @GET("/method/x")
  @Guard("method == 'GET'")
  byMethod(): object {
    return {byMethod: true};
  }

  @GET("/identity/x")
  @Guard("identified() and inGrant('EDITOR')")
  byIdentity(): object {
    return {byIdentity: true};
  }

  @GET("/owner/<name>")
  @GuardResult("result.owner == identity.name")
  byOwner(@PathParam("name") name: string): object {
    return {owner: name};
  }

  /** stacked rules: every one of them has to hold */
  @GET("/stacked-pass")
  @Guard("inGrant('EDITOR')")
  @Guard("identified()")
  stackedPass(): object {
    return {stacked: "pass"};
  }

  @GET("/stacked-fail")
  @Guard("inGrant('EDITOR')")
  @Guard("inGrant('ADMIN')")
  stackedFail(): object {
    return {stacked: "fail"};
  }
}

@SecurityConfiguration({
  authenticator,
  guards: guards => guards.anyRequest("identified()")
})
@RootModule({shared_providers: [], controllers: [ScopeController]})
class Application {
}

function send(port: number, path: string, headers: Record<string, string> = {}): Promise<{status: number; body: any}> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({port, path, headers}, (response: IncomingMessage) => {
      const chunks: Array<Buffer> = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let body: any = text;
        try {
          body = JSON.parse(text);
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

describe("what a method rule can read", () => {
  let server: ReturnType<typeof createServer>;
  let port: number;
  const auth = {authorization: "Bearer t"};

  beforeAll(async () => {
    server = createServer();
    await pipeServer(server, Application);
    await new Promise<void>(resolve => server.listen(0, () => resolve()));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it("should read a request header", async () => {
    expect((await send(port, "/scope/header/x", {...auth, "x-probe": "yes"})).status).toBe(200);
    expect((await send(port, "/scope/header/x", {...auth, "x-probe": "no"})).status).toBe(403);
  });

  it("should read a query value", async () => {
    expect((await send(port, "/scope/query/x?probe=yes", auth)).status).toBe(200);
    expect((await send(port, "/scope/query/x?probe=no", auth)).status).toBe(403);
  });

  it("should read the path without its query string", async () => {
    expect((await send(port, "/scope/path/x", auth)).status).toBe(200);
    /** the query string is not part of the path, so a rule still matches */
    expect((await send(port, "/scope/path/x?other=1", auth)).status).toBe(200);
  });

  it("should read the request method", async () => {
    expect((await send(port, "/scope/method/x", auth)).status).toBe(200);
  });

  it("should read the identity", async () => {
    expect((await send(port, "/scope/identity/x", auth)).status).toBe(200);
    expect((await send(port, "/scope/identity/x")).status).toBe(401);
  });

  it("should read the handler result in @GuardResult", async () => {
    expect((await send(port, "/scope/owner/ada", auth)).status).toBe(200);
  });

  it("should deny when the result rule does not hold", async () => {
    expect((await send(port, "/scope/owner/bob", auth)).status).toBe(403);
  });

  it("should require every stacked @Guard to hold", async () => {
    expect((await send(port, "/scope/stacked-pass", auth)).status).toBe(200);
    /** ada is an editor, not an admin, so the second rule denies even though the first passes */
    expect((await send(port, "/scope/stacked-fail", auth)).status).toBe(403);
  });

  it("should reject a route parameter at declaration time", () => {
    /** `#id` cannot resolve on a method, so it fails at boot instead of denying every request */
    expect(() => Guard("#id == identity.name")).toThrow(/only available in a route rule/);
    expect(() => GuardResult("#id == identity.name")).toThrow(/only available in a route rule/);
    expect(() => Guard("identified() and #id == '1'")).toThrow(/route parameters/);
    expect(() => Guard("not #id == '1'")).toThrow(/route parameters/);
  });
});
