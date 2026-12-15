import {createServer, IncomingMessage} from "http";
import {request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Controller, GET, pipeServer, RootModule} from "@typeix/resty";
import {ApiProperty, ApiResponse} from "../decorators";
import {SwaggerModule} from "../swagger-module";
import {getSwaggerDocument, pipeSwagger} from "./server";

class WidgetDto {
  @ApiProperty()
  id: string;
}

@Controller({path: "/widgets"})
class WidgetsController {
  @GET()
  @ApiResponse({status: 200, type: WidgetDto, isArray: true})
  list(): WidgetDto[] {
    return [];
  }
}

@RootModule({shared_providers: [], controllers: [WidgetsController]})
class WidgetsApp {
}

@RootModule({shared_providers: [], controllers: []})
class NotPipedApp {
}

interface HttpResult {
  status: number;
  body: string;
  headers: Record<string, any>;
}

function fetchUrl(url: string): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, (response: IncomingMessage) => {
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
  return new Promise(resolve => server.listen(0, () => {
    resolve((server.address() as AddressInfo).port);
  }));
}

function close(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()));
}

describe("pipeSwagger", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;
  let moduleInjector: any;

  beforeAll(async () => {
    server = createServer();
    moduleInjector = await pipeServer(server, WidgetsApp);
    await pipeSwagger(server, WidgetsApp, {
      path: "/docs",
      yaml: true,
      cdn: true,
      info: {title: "Widgets API", version: "1.0.0"}
    });
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should throw when pipeServer was not called", async () => {
    const plain = createServer();
    await expect(pipeSwagger(plain, NotPipedApp)).rejects.toThrow(
      "Rest application server must be initialized, please use await pipeServer(server, Application) first"
    );
  });

  it("should serve the openapi document", async () => {
    const response = await fetchUrl(`http://localhost:${port}/docs/openapi.json`);
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    const document = JSON.parse(response.body);
    expect(document.info.title).toBe("Widgets API");
    expect(Object.keys(document.paths)).toEqual(["/widgets"]);
    expect(document.paths["/widgets"].get.responses["200"].content["application/json"].schema).toEqual({
      type: "array",
      items: {$ref: "#/components/schemas/WidgetDto"}
    });
  });

  it("should serve the ui page and the yaml document", async () => {
    const page = await fetchUrl(`http://localhost:${port}/docs`);
    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.body).toContain("swagger-ui-bundle.js");
    const yaml = await fetchUrl(`http://localhost:${port}/docs/openapi.yaml`);
    expect(yaml.status).toBe(200);
    expect(yaml.body).toContain("openapi:");
    expect(yaml.body).toContain("WidgetDto");
  });

  it("should keep serving application routes", async () => {
    const response = await fetchUrl(`http://localhost:${port}/widgets`);
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual([]);
  });

  it("should expose the generated document", () => {
    const document = getSwaggerDocument(WidgetsApp)!;
    expect(document).toBeDefined();
    expect(Object.keys(document.paths)).toEqual(["/widgets"]);
    expect(getSwaggerDocument(WidgetsApp, "/unknown")).toBeUndefined();
  });

  it("should match the static scanner and the runtime route definitions", () => {
    const staticDocument = SwaggerModule.createDocument(WidgetsApp);
    const injectorDocument = SwaggerModule.createDocumentFromInjector(moduleInjector);
    const runtimePaths = Object.keys(getSwaggerDocument(WidgetsApp)!.paths).sort();
    expect(Object.keys(staticDocument.paths).sort()).toEqual(runtimePaths);
    expect(Object.keys(injectorDocument.paths).sort()).toEqual(runtimePaths);
  });

  it("should register a second mount path programmatically", async () => {
    SwaggerModule.setup("/api-docs", moduleInjector.getInjector(WidgetsApp), getSwaggerDocument(WidgetsApp)!, {
      ui: "none"
    });
    const response = await fetchUrl(`http://localhost:${port}/api-docs/openapi.json`);
    expect(response.status).toBe(200);
    expect(Object.keys(JSON.parse(response.body).paths)).toEqual(["/widgets"]);
  });

  it("should be idempotent for the same mount path", async () => {
    const result = await pipeSwagger(server, WidgetsApp, {path: "/docs"});
    expect(result).toBe(moduleInjector);
    const response = await fetchUrl(`http://localhost:${port}/docs/openapi.json`);
    expect(response.status).toBe(200);
  });

  it("should answer 404 for unknown documentation paths", async () => {
    const response = await fetchUrl(`http://localhost:${port}/docs/unknown/route`);
    expect(response.status).toBe(404);
  });
});
