import {createServer} from "http";
import {get as httpGet} from "http";
import {AddressInfo} from "net";
import {Controller, GET, Module, pipeServer, RootModule} from "@typeix/resty";
import {ApiProperty, ApiResponse, ApiTags} from "../decorators";
import {matchesPathPrefix, stripPathPrefix} from "./path-converter";
import {getDiagnostics} from "./document-builder";
import {SwaggerModule} from "../swagger-module";
import {getSwaggerDocument, pipeSwagger} from "../servers/server";

/**
 * Two versions with their own controllers, the recommended layout: every version
 * module carries the version as its `path`.
 */
class V1UserDto {
  @ApiProperty()
  id: string;
}

class V2UserDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  displayName: string;
}

@ApiTags("users")
@Controller({path: "/users"})
class UsersV1Controller {
  @GET()
  @ApiResponse({status: 200, type: V1UserDto, isArray: true})
  list(): V1UserDto[] {
    return [{id: "1"}];
  }
}

@ApiTags("users")
@Controller({path: "/users"})
class UsersV2Controller {
  @GET()
  @ApiResponse({status: 200, type: V2UserDto, isArray: true})
  list(): V2UserDto[] {
    return [{id: "1", displayName: "Ada"}];
  }
}

@Module({path: "/v1", controllers: [UsersV1Controller]})
class V1Module {
}

@Module({path: "/v2", controllers: [UsersV2Controller]})
class V2Module {
}

@RootModule({shared_providers: [], controllers: [], imports: [V1Module, V2Module]})
class VersionedApp {
}

/**
 * One controller mounted under two versions, the case include lists cannot split
 */
@Controller({path: "/items"})
class ItemsController {
  @GET()
  @ApiResponse({status: 200, type: V1UserDto, isArray: true})
  list(): V1UserDto[] {
    return [];
  }
}

@Module({path: "/v1", controllers: [ItemsController]})
class ItemsV1Module {
}

@Module({path: "/v2", controllers: [ItemsController]})
class ItemsV2Module {
}

@RootModule({shared_providers: [], controllers: [], imports: [ItemsV1Module, ItemsV2Module]})
class SharedControllerApp {
}

function get(port: number, path: string): Promise<{status: number; body: string}> {
  return new Promise((resolve, reject) => {
    const request = httpGet({port, path}, response => {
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

describe("api versioning", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;
  let moduleInjector: any;

  beforeAll(async () => {
    server = createServer();
    moduleInjector = await pipeServer(server, VersionedApp);
    await pipeSwagger(server, VersionedApp, {path: "/docs", cdn: true, yaml: false});
    await pipeSwagger(server, VersionedApp, {
      path: "/docs/v1",
      include: [UsersV1Controller],
      info: {title: "Users API", version: "1.0.0"}
    });
    await pipeSwagger(server, VersionedApp, {
      path: "/docs/v2",
      include: [UsersV2Controller],
      info: {title: "Users API", version: "2.0.0"}
    });
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should serve every version from one root module", async () => {
    expect((await get(port, "/v1/users")).status).toBe(200);
    expect((await get(port, "/v2/users")).status).toBe(200);
    expect((await get(port, "/users")).status).toBe(404);
  });

  it("should document all versions in one combined document", async () => {
    const response = await get(port, "/docs/openapi.json");
    const document = JSON.parse(response.body);
    expect(Object.keys(document.paths).sort()).toEqual(["/v1/users", "/v2/users"]);
    expect(Object.keys(document.components.schemas).sort()).toEqual(["V1UserDto", "V2UserDto"]);
  });

  it("should serve one document per version", async () => {
    const v1 = JSON.parse((await get(port, "/docs/v1/openapi.json")).body);
    const v2 = JSON.parse((await get(port, "/docs/v2/openapi.json")).body);
    expect(v1.info.version).toBe("1.0.0");
    expect(Object.keys(v1.paths)).toEqual(["/v1/users"]);
    expect(Object.keys(v1.components.schemas)).toEqual(["V1UserDto"]);
    expect(v2.info.version).toBe("2.0.0");
    expect(Object.keys(v2.paths)).toEqual(["/v2/users"]);
    expect(Object.keys(v2.components.schemas)).toEqual(["V2UserDto"]);
  });

  it("should keep documents addressable per mount path", () => {
    expect(Object.keys(getSwaggerDocument(VersionedApp)!.paths).sort()).toEqual(["/v1/users", "/v2/users"]);
    expect(Object.keys(getSwaggerDocument(VersionedApp, "/docs/v2")!.paths)).toEqual(["/v2/users"]);
  });

  it("should split a shared controller by path prefix", () => {
    const definitions = require("../document/route-scanner").scanRoutes(SharedControllerApp);
    expect(definitions.length).toBe(2);
    const v1 = SwaggerModule.createDocumentFromDefinitions(definitions, {
      includePathPrefix: "/v1",
      info: {title: "Items API", version: "1.0.0"}
    });
    const v2 = SwaggerModule.createDocumentFromDefinitions(definitions, {
      includePathPrefix: ["v2"],
      info: {title: "Items API", version: "2.0.0"}
    });
    expect(Object.keys(v1.paths)).toEqual(["/v1/items"]);
    expect(Object.keys(v2.paths)).toEqual(["/v2/items"]);
  });

  it("should strip the version prefix and document it as a server", () => {
    const definitions = require("../document/route-scanner").scanRoutes(SharedControllerApp);
    const document = SwaggerModule.createDocumentFromDefinitions(definitions, {
      includePathPrefix: "/v2",
      stripPathPrefix: "/v2",
      servers: [{url: "/v2"}],
      info: {title: "Items API", version: "2.0.0"}
    });
    expect(Object.keys(document.paths)).toEqual(["/items"]);
    expect(document.servers).toEqual([{url: "/v2"}]);
    expect(getDiagnostics(document)).toEqual([]);
  });

  it("should warn when the strip prefix matches nothing", () => {
    const definitions = require("../document/route-scanner").scanRoutes(SharedControllerApp);
    const document = SwaggerModule.createDocumentFromDefinitions(definitions, {stripPathPrefix: "/v3"});
    expect(getDiagnostics(document)[0].message).toContain("did not match any documented route");
  });

  it("should read the live route definitions per version", () => {
    const definitions = require("@typeix/resty").getRouteDefinitions(moduleInjector);
    const v1Paths = definitions
      .map((item: any) => require("@typeix/resty").getRoutePath(item, item.module.metadata.path))
      .filter((path: string) => matchesPathPrefix(path, "/v1"));
    expect(v1Paths).toEqual(["/v1/users"]);
  });
});

describe("version prefix helpers", () => {

  it("should match whole path segments only", () => {
    expect(matchesPathPrefix("/v1/users", "/v1")).toBe(true);
    expect(matchesPathPrefix("/v1", "/v1")).toBe(true);
    expect(matchesPathPrefix("/v10/users", "/v1")).toBe(false);
    expect(matchesPathPrefix("/users", "/v1")).toBe(false);
    expect(matchesPathPrefix("/v2/users", ["v1", "v2"])).toBe(true);
    expect(matchesPathPrefix("/users", undefined)).toBe(true);
    expect(matchesPathPrefix("/users", [])).toBe(true);
  });

  it("should strip a version prefix", () => {
    expect(stripPathPrefix("/v2/users/<id>", "/v2")).toBe("/users/<id>");
    expect(stripPathPrefix("/v2/users", "v2/")).toBe("/users");
    expect(stripPathPrefix("/v2", "/v2")).toBe("/");
    expect(stripPathPrefix("/users", "/v2")).toBe("/users");
    expect(stripPathPrefix("/users", "/")).toBe("/users");
  });
});
