import {createServer, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Controller, GET, pipeServer, RootModule} from "@typeix/resty";
import {pipeSwagger} from "@typeix/resty-swagger";
import {DefaultAuthenticator, SecurityConfiguration, TokenChecker, identityOf} from "./index";

@Controller({path: "/private"})
class PrivateController {
  @GET()
  read(): object {
    return {secret: true};
  }
}

const authenticator = new DefaultAuthenticator()
  .add(new TokenChecker(token => token === "dev"
    ? identityOf({name: "dev", grants: ["ROLE_DEVELOPER"]})
    : null));

@SecurityConfiguration({
  authenticator: {provide: DefaultAuthenticator, useFactory: () => authenticator},
  guards: guards => guards
    .match("/public/**", "allow()")
    .match("/docs/**", "inGrant('DEVELOPER')")
    .anyRequest("identified()")
})
@RootModule({shared_providers: [], controllers: [PrivateController]})
class DocsApp {
}

@RootModule({shared_providers: [], controllers: [PrivateController]})
class UndocumentedApp {
}

function get(port: number, path: string, headers: Record<string, string> = {}): Promise<{status: number; body: string}> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({port, path, headers}, (response: IncomingMessage) => {
      const chunks: Array<Buffer> = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode!,
        body: Buffer.concat(chunks).toString("utf8")
      }));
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

describe("documentation behind the guard chain", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    await pipeServer(server, DocsApp);
    await pipeSwagger(server, DocsApp, {path: "/docs"});
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should deny the openapi document without a credential", async () => {
    const response = await get(port, "/docs/openapi.json");
    expect(response.status).toBe(401);
    expect(JSON.parse(response.body).message).toBe("Unauthorized");
    /** the document never leaked */
    expect(response.body).not.toContain('\"openapi\"');
  });

  it("should deny the ui page without a credential", async () => {
    const response = await get(port, "/docs");
    expect(response.status).toBe(401);
  });

  it("should deny with a credential that holds no grant", async () => {
    const response = await get(port, "/docs/openapi.json", {authorization: "Bearer viewer"});
    expect(response.status).toBe(401);
  });

  it("should serve the document when the grant is present", async () => {
    const response = await get(port, "/docs/openapi.json", {authorization: "Bearer dev"});
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body).info).toBeDefined();
  });

  it("should still protect the application route", async () => {
    expect((await get(port, "/private")).status).toBe(401);
    expect((await get(port, "/private", {authorization: "Bearer dev"})).status).toBe(200);
  });

  it("should leave an application without a chain public", async () => {
    const plainServer = createServer();
    await pipeServer(plainServer, UndocumentedApp);
    await pipeSwagger(plainServer, UndocumentedApp, {path: "/docs"});
    const plainPort = await listen(plainServer);
    expect((await get(plainPort, "/docs/openapi.json")).status).toBe(200);
    await close(plainServer);
  });
});
