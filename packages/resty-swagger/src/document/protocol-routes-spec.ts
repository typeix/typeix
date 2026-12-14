import {createServer, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {
  Controller,
  createRouteDefinition,
  GET,
  pipeServer,
  POST,
  registerRouteDescriptors,
  RootModule,
  RouteDescriptor
} from "@typeix/resty";
import {SwaggerModule} from "../swagger-module";
import {pipeSwagger} from "../servers/server";

@Controller({path: "/local"})
class LocalController {
  @GET()
  list(): any {
    return [];
  }
}

/** Declared as a class but deliberately not listed in any module's controllers array. */
@Controller({path: "/agent"})
class AgentController {
  @POST("/support")
  support(): any {
    return {};
  }

  @GET("/only")
  only(): any {
    return {};
  }
}

@RootModule({shared_providers: [], controllers: [LocalController]})
class App {
}

function descriptorOf(method: Function, propertyKey: string, path: string, extra: Partial<RouteDescriptor> = {}): RouteDescriptor {
  const definition = createRouteDefinition({name: propertyKey, decorator: method}, AgentController);
  return {
    ...definition,
    path,
    ...extra
  };
}

function fetchUrl(url: string): Promise<{status: number; body: string}> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, response => {
      let body = "";
      response.on("data", chunk => body += chunk);
      response.on("end", () => resolve({status: response.statusCode as number, body}));
    });
    request.on("error", reject);
    request.end();
  });
}

describe("protocol route descriptors", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;
  let moduleInjector: any;

  beforeAll(async () => {
    server = createServer();
    moduleInjector = await pipeServer(server, App);
    registerRouteDescriptors(moduleInjector, "ai", [
      descriptorOf(POST, "support", "/agent/support", {
        protocol: "ai",
        documentation: {
          summary: "Talk to the agent",
          tags: ["agent"],
          produces: ["text/event-stream"]
        }
      })
    ]);
    await pipeSwagger(server, App, {
      path: "/docs",
      ui: "none",
      yaml: true,
      cdn: true,
      includeProtocolRoutes: true,
      info: {title: "Protocol API", version: "1.0.0"}
    });
    port = await new Promise<number>(resolve => server.listen(0, () => {
      resolve((server.address() as AddressInfo).port);
    }));
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it("should exclude protocol routes by default so existing documents are unchanged", () => {
    const document = SwaggerModule.createDocumentFromInjector(moduleInjector);
    expect(Object.keys(document.paths)).toEqual(["/local"]);
  });

  it("should include registered descriptors with their documentation when opted in", async () => {
    const response = await fetchUrl(`http://localhost:${port}/docs/openapi.json`);
    expect(response.status).toBe(200);
    const document = JSON.parse(response.body);
    expect(Object.keys(document.paths).sort()).toEqual(["/agent/support", "/local"]);
    const operation = document.paths["/agent/support"].post;
    expect(operation.summary).toBe("Talk to the agent");
    expect(operation.tags).toEqual(["agent"]);
    expect(operation.responses["200"].content["text/event-stream"]).toBeDefined();
  });

  it("should rebuild the served document after a later protocol registers routes", async () => {
    registerRouteDescriptors(moduleInjector, "graphql", [
      descriptorOf(GET, "only", "/graphql", {
        protocol: "graphql",
        documentation: {tags: ["graphql"], produces: ["application/json"]}
      })
    ]);
    const response = await fetchUrl(`http://localhost:${port}/docs/openapi.json`);
    const document = JSON.parse(response.body);
    expect(Object.keys(document.paths).sort()).toEqual(["/agent/support", "/graphql", "/local"]);
    const yaml = await fetchUrl(`http://localhost:${port}/docs/openapi.yaml`);
    expect(yaml.body).toContain("/graphql");
  });

  it("should let an application route win over a descriptor at the same verb and path", async () => {
    registerRouteDescriptors(moduleInjector, "shadow", [
      descriptorOf(GET, "only", "/local", {
        documentation: {summary: "Shadowed summary"}
      })
    ]);
    const response = await fetchUrl(`http://localhost:${port}/docs/openapi.json`);
    const document = JSON.parse(response.body);
    expect(document.paths["/local"].get.summary).toBeUndefined();
  });
});
