import {createServer, get as httpGet, IncomingMessage} from "http";
import {AddressInfo} from "net";
import {mkdtempSync, writeFileSync} from "fs";
import {tmpdir} from "os";
import * as path from "path";
import {
  Controller,
  GET,
  InterceptedRequest,
  pipeServer,
  RequestInterceptor,
  RootModule
} from "@typeix/resty";
import {escapeHtml, renderHtml} from "./html";
import {normalizeBase, resolveAssetsDir} from "./serve";
import {pipeSwagger} from "../servers/server";
import {getSwaggerDocument} from "../servers/server";
import {OpenApiDocument} from "../schema/openapi-types";

const DOCUMENT: OpenApiDocument = {
  openapi: "3.1.0",
  info: {title: "Users <API>", version: "1.0.0"},
  paths: {"/users": {get: {responses: {"200": {description: "OK"}}}}}
};

@Controller({path: "/users"})
class UsersController {
  @GET()
  list(): object {
    return {users: []};
  }
}

@RootModule({shared_providers: [], controllers: [UsersController]})
class App {
}

@RootModule({shared_providers: [], controllers: []})
class DocsOnlyApp {
}

interface HttpResult {
  status: number;
  body: string;
  headers: Record<string, any>;
}

function get(port: number, requestPath: string): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const request = httpGet({port, path: requestPath}, (response: IncomingMessage) => {
      const chunks: Array<Buffer> = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode!,
        body: Buffer.concat(chunks).toString("utf8"),
        headers: response.headers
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

describe("ui helpers", () => {

  it("should escape html", () => {
    expect(escapeHtml("<a href=\"x\">'&'</a>")).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });

  it("should render swagger ui from cdn and locally", () => {
    const cdn = renderHtml("swagger", {title: "Docs", specUrl: "/docs/openapi.json", base: "/docs", cdn: true});
    expect(cdn).toContain("https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js");
    expect(cdn).toContain("url: \"/docs/openapi.json\"");
    const local = renderHtml("swagger", {title: "Docs", specUrl: "/docs/openapi.json", base: "/docs", cdn: false});
    expect(local).toContain("href=\"/docs/swagger-ui.css\"");
    expect(local).toContain("src=\"/docs/swagger-ui-bundle.js\"");
  });

  it("should render scalar and redoc", () => {
    const options = {title: "Docs", specUrl: "/docs/openapi.json", base: "/docs", cdn: true};
    expect(renderHtml("scalar", options)).toContain("data-url=\"/docs/openapi.json\"");
    expect(renderHtml("redoc", options)).toContain("spec-url=\"/docs/openapi.json\"");
    expect(renderHtml("none", options)).toContain("swagger-ui-bundle.js");
  });

  it("should normalize mount paths", () => {
    expect(normalizeBase()).toBe("/docs");
    expect(normalizeBase("docs")).toBe("/docs");
    expect(normalizeBase("/docs/")).toBe("/docs");
    expect(normalizeBase("/")).toBe("/");
  });

  it("should resolve assets directory", () => {
    expect(resolveAssetsDir("/tmp/assets")).toBe("/tmp/assets");
  });
});

describe("documentation routes", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;
  let assetsDir: string;

  beforeAll(async () => {
    assetsDir = mkdtempSync(path.join(tmpdir(), "resty-swagger-"));
    writeFileSync(path.join(assetsDir, "swagger-ui.css"), "body{}", "utf8");
    server = createServer();
    await pipeServer(server, App);
    await pipeSwagger(server, App, {path: "/docs", yaml: true, cdn: false, assets: assetsDir});
    await pipeSwagger(server, App, {path: "/api", ui: "none", info: {title: "Second mount"}});
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should serve the document with the right content type", async () => {
    const response = await get(port, "/docs/openapi.json");
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(JSON.parse(response.body).info.title).toBe("API");
  });

  it("should serve the yaml document", async () => {
    const response = await get(port, "/docs/openapi.yaml");
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("application/yaml");
    expect(response.body).toContain("openapi:");
  });

  it("should serve the ui page", async () => {
    const response = await get(port, "/docs");
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.body).toContain("swagger-ui-bundle.js");
  });

  it("should serve self hosted assets", async () => {
    const response = await get(port, "/docs/swagger-ui.css");
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("text/css");
    expect(response.body).toBe("body{}");
  });

  it("should answer 404 for a missing or traversing asset", async () => {
    const missing = await get(port, "/docs/missing.css");
    expect(missing.status).toBe(404);
    expect(JSON.parse(missing.body)).toEqual({message: "Not found: missing.css"});

    const traversal = await get(port, "/docs/..%2Fsecret");
    expect(traversal.status).toBe(404);
  });

  it("should serve only the document when the ui is disabled", async () => {
    expect((await get(port, "/api/openapi.json")).status).toBe(200);
    expect((await get(port, "/api")).status).toBe(404);
  });

  it("should mount two documents on one server", async () => {
    expect(getSwaggerDocument(App, "/docs")).toBeDefined();
    expect(getSwaggerDocument(App, "/api")).toBeDefined();
    expect((await get(port, "/api/openapi.json")).body).toContain("Second mount");
  });

  it("should keep serving application routes", async () => {
    const response = await get(port, "/users");
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({users: []});
  });
});

/**
 * The point of registering the endpoints through `createRouteHandler`: an interceptor -
 * the layer a security package uses - now runs for the documentation routes too.
 */
describe("documentation routes pipeline", () => {

  const seen: Array<string> = [];

  class SpyInterceptor implements RequestInterceptor {
    async invoke(method: InterceptedRequest): Promise<any> {
      seen.push(method.route.path);
      return await method.handler();
    }
  }

  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    seen.length = 0;
    server = createServer();
    await pipeServer(server, DocsOnlyApp, {interceptors: [SpyInterceptor]});
    await pipeSwagger(server, DocsOnlyApp, {path: "/docs", yaml: true});
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should run a global interceptor for the document route", async () => {
    seen.length = 0;
    const response = await get(port, "/docs/openapi.json");
    expect(response.status).toBe(200);
    expect(seen).toEqual(["/docs/openapi.json"]);
  });

  it("should run a global interceptor for the page and yaml routes", async () => {
    seen.length = 0;
    await get(port, "/docs");
    await get(port, "/docs/openapi.yaml");
    expect(seen).toEqual(["/docs", "/docs/openapi.yaml"]);
  });

  it("should let an interceptor deny a documentation route", async () => {
    /** its own root module: one module graph per server, a class cannot be piped twice */
    @RootModule({shared_providers: [], controllers: []})
    class GuardedApp {
    }
    const guardedServer = createServer();
    class DenyInterceptor implements RequestInterceptor {
      async invoke(): Promise<any> {
        return {message: "denied"};
      }
    }
    await pipeServer(guardedServer, GuardedApp, {interceptors: [DenyInterceptor]});
    await pipeSwagger(guardedServer, GuardedApp, {path: "/docs"});
    const guardedPort = await listen(guardedServer);

    const response = await get(guardedPort, "/docs/openapi.json");
    expect(JSON.parse(response.body)).toEqual({message: "denied"});
    /** the handler was never reached: no document was served */
    expect(response.body).not.toContain("openapi");
    await close(guardedServer);
  });
});
