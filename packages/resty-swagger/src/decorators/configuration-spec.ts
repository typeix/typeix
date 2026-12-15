import {createServer, IncomingMessage} from "http";
import {request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Controller, GET, pipeServer, RootModule} from "@typeix/resty";
import {ApiProperty} from "./index";
import {
  SwaggerConfiguration,
  mergeSwaggerConfiguration,
  swaggerConfigurationOf
} from "./configuration";
import {getSwaggerDocument, pipeSwagger, SwaggerServerConfig} from "../servers/server";

class WidgetDto {
  @ApiProperty()
  id: string;
}

@Controller({path: "/widgets"})
class WidgetsController {
  @GET()
  list(): WidgetDto[] {
    return [];
  }
}

describe("@SwaggerConfiguration declaration", () => {

  it("should publish the configuration", () => {
    @SwaggerConfiguration({path: "/docs", info: {title: "API", version: "1.0.0"}})
    class Application {
    }
    expect(swaggerConfigurationOf(Application)?.path).toBe("/docs");
    expect(swaggerConfigurationOf(Application)?.info?.title).toBe("API");
  });

  it("should answer undefined without the decorator", () => {
    class Bare {
    }
    expect(swaggerConfigurationOf(Bare)).toBeUndefined();
  });

  it("should copy the object and replace its nested maps", () => {
    const config: SwaggerServerConfig = {
      info: {title: "Before"},
      securitySchemes: {bearer: {type: "http", scheme: "bearer"}}
    };
    @SwaggerConfiguration(config)
    class Target {
    }
    /** top level keys and map entries added after the declaration do not reach pipeSwagger */
    config.info!.title = "After";
    config.path = "/late";
    (config.securitySchemes as any).apiKey = {type: "apiKey"};
    delete config.info;
    expect(swaggerConfigurationOf(Target)?.info?.title).toBe("Before");
    expect(swaggerConfigurationOf(Target)?.path).toBeUndefined();
    expect(Object.keys(swaggerConfigurationOf(Target)!.securitySchemes!)).toEqual(["bearer"]);
  });

  it("should accept an empty configuration", () => {
    @SwaggerConfiguration()
    class Target {
    }
    expect(swaggerConfigurationOf(Target)).toEqual({});
  });
});

describe("@SwaggerConfiguration validation", () => {

  it("should reject an empty mount path", () => {
    expect(() => SwaggerConfiguration({path: ""})).toThrow(/path must be a non empty string/);
    expect(() => SwaggerConfiguration({path: 42 as any})).toThrow(/path must be a non empty string/);
  });

  it("should reject an unknown ui kind", () => {
    expect(() => SwaggerConfiguration({ui: "slides" as any}))
      .toThrow(/ui must be one of swagger, scalar, redoc, none, received "slides"/);
    expect(() => SwaggerConfiguration({ui: "redoc"})).not.toThrow();
  });

  it("should reject an unknown spec version", () => {
    expect(() => SwaggerConfiguration({specVersion: "2.0" as any}))
      .toThrow(/specVersion must be one of 3.0.3, 3.1.0/);
  });

  it("should reject non boolean switches", () => {
    expect(() => SwaggerConfiguration({cdn: "yes"} as any)).toThrow(/cdn must be a boolean/);
    expect(() => SwaggerConfiguration({yaml: 1} as any)).toThrow(/yaml must be a boolean/);
    expect(() => SwaggerConfiguration({strict: "always"} as any)).toThrow(/strict must be a boolean/);
  });

  it("should reject a non string info field", () => {
    expect(() => SwaggerConfiguration({info: {version: 1} as any}))
      .toThrow(/info.version must be a string/);
  });

  it("should reject a server without a url", () => {
    expect(() => SwaggerConfiguration({servers: [{description: "prod"}] as any}))
      .toThrow(/servers\[0\] must be an object with a non empty url/);
    expect(() => SwaggerConfiguration({servers: [{url: "/v1"}]})).not.toThrow();
  });

  it("should reject a tag without a name", () => {
    expect(() => SwaggerConfiguration({tags: [{description: "x"}] as any}))
      .toThrow(/tags\[0\] must be an object with a non empty name/);
  });

  it("should reject a non array include", () => {
    expect(() => SwaggerConfiguration({include: WidgetsController} as any))
      .toThrow(/include must be an array of controller classes/);
    expect(() => SwaggerConfiguration({include: [WidgetsController]})).not.toThrow();
    expect(() => SwaggerConfiguration({exclude: ["nope"]} as any))
      .toThrow(/exclude\[0\] must be a controller class/);
  });

  it("should reject an empty includePathPrefix", () => {
    expect(() => SwaggerConfiguration({includePathPrefix: ""})).toThrow(/includePathPrefix must be a non empty string/);
    expect(() => SwaggerConfiguration({includePathPrefix: ["/v1", ""]})).toThrow(/includePathPrefix/);
    expect(() => SwaggerConfiguration({includePathPrefix: "/v1"})).not.toThrow();
  });

  it("should reject a non object", () => {
    expect(() => SwaggerConfiguration(null as any)).toThrow(/configuration must be an object/);
  });
});

describe("mergeSwaggerConfiguration", () => {

  it("should answer an empty object when neither is given", () => {
    expect(mergeSwaggerConfiguration(undefined, undefined)).toEqual({});
  });

  it("should let the explicit configuration win per key", () => {
    const merged = mergeSwaggerConfiguration({path: "/docs", yaml: true}, {path: "/api"});
    expect(merged.path).toBe("/api");
    expect(merged.yaml).toBe(true);
  });

  it("should merge info one key at a time", () => {
    const merged = mergeSwaggerConfiguration(
      {info: {title: "API", version: "1.0.0", description: "kept"}},
      {info: {version: "2.0.0"}}
    );
    expect(merged.info).toMatchObject({title: "API", version: "2.0.0", description: "kept"});
  });

  it("should merge securitySchemes one key at a time", () => {
    const merged = mergeSwaggerConfiguration(
      {securitySchemes: {bearer: {type: "http", scheme: "bearer"}}},
      {securitySchemes: {apiKey: {type: "apiKey", name: "x", in: "header"} as any}}
    );
    expect(Object.keys(merged.securitySchemes!).sort()).toEqual(["apiKey", "bearer"]);
  });

  it("should replace arrays whole", () => {
    const merged = mergeSwaggerConfiguration(
      {servers: [{url: "/v1"}], tags: [{name: "a"}]},
      {servers: [{url: "/v2"}]}
    );
    expect(merged.servers).toEqual([{url: "/v2"}]);
    expect(merged.tags).toEqual([{name: "a"}]);
  });

  it("should build info and securitySchemes from the argument alone", () => {
    const merged = mergeSwaggerConfiguration(undefined, {info: {title: "Only"}});
    expect(merged.info).toEqual({title: "Only"});
  });
});

describe("@typeix/resty-swagger root barrel", () => {
  it("should resolve the configuration surface from the package root", () => {
    const root = require("../index");
    expect(typeof root.SwaggerConfiguration).toBe("function");
    expect(typeof root.swaggerConfigurationOf).toBe("function");
    expect(typeof root.mergeSwaggerConfiguration).toBe("function");
    expect(typeof root.pipeSwagger).toBe("function");
    expect(root.SWAGGER_CONFIGURATION).toBe("@typeix:swagger:configuration");
  });
});

interface HttpResult {
  status: number;
  body: string;
}

function fetchUrl(url: string): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, (response: IncomingMessage) => {
      const chunks: Array<Buffer> = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({status: response.statusCode!, body: Buffer.concat(chunks).toString("utf8")}));
    });
    request.on("error", reject);
    request.end();
  });
}

describe("pipeSwagger reads the decorator", () => {

  @SwaggerConfiguration({
    path: "/docs",
    yaml: true,
    info: {title: "Declared API", version: "1.0.0", description: "from the decorator"}
  })
  @RootModule({shared_providers: [], controllers: [WidgetsController]})
  class DeclaredApp {
  }

  @SwaggerConfiguration({
    path: "/docs",
    info: {title: "Base API", version: "1.0.0"},
    securitySchemes: {bearer: {type: "http", scheme: "bearer"}}
  })
  @RootModule({shared_providers: [], controllers: [WidgetsController]})
  class MergedApp {
  }

  let server: ReturnType<typeof createServer>;
  let port: number;

  afterEach(async () => {
    if (server?.listening) {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it("should use the declared configuration when no argument is given", async () => {
    server = createServer();
    await pipeServer(server, DeclaredApp);
    await pipeSwagger(server, DeclaredApp);
    port = await new Promise(resolve => server.listen(0, () => resolve((server.address() as AddressInfo).port)));

    const document = getSwaggerDocument(DeclaredApp, "/docs")!;
    expect(document.info).toMatchObject({title: "Declared API", version: "1.0.0", description: "from the decorator"});

    const spec = await fetchUrl(`http://localhost:${port}/docs/openapi.json`);
    expect(spec.status).toBe(200);
    expect(JSON.parse(spec.body).info.title).toBe("Declared API");

    /** `yaml: true` came from the decorator, so the yaml endpoint exists */
    const yaml = await fetchUrl(`http://localhost:${port}/docs/openapi.yaml`);
    expect(yaml.status).toBe(200);
  });

  it("should let the argument win per key and merge info one key at a time", async () => {
    server = createServer();
    await pipeServer(server, MergedApp);
    await pipeSwagger(server, MergedApp, {info: {version: "2.0.0"}});
    port = await new Promise(resolve => server.listen(0, () => resolve((server.address() as AddressInfo).port)));

    const document = getSwaggerDocument(MergedApp, "/docs")!;
    /** the declared title survives, the declared version is replaced */
    expect(document.info).toMatchObject({title: "Base API", version: "2.0.0"});
    /** the declared scheme survives a merge that never mentions it */
    expect(document.components?.securitySchemes?.bearer).toMatchObject({type: "http", scheme: "bearer"});

    const spec = await fetchUrl(`http://localhost:${port}/docs/openapi.json`);
    expect(JSON.parse(spec.body).info.version).toBe("2.0.0");
  });

  /**
   * A second class, because `createModuleInjector` caches the module injector on the root module:
   * piping `DeclaredApp` again would reuse the router that already carries its `/docs` routes.
   */
  @SwaggerConfiguration({path: "/docs", info: {title: "Moved API", version: "1.0.0"}})
  @RootModule({shared_providers: [], controllers: [WidgetsController]})
  class MovedApp {
  }

  it("should mount where the argument says, not where the decorator says", async () => {
    server = createServer();
    await pipeServer(server, MovedApp);
    await pipeSwagger(server, MovedApp, {path: "/api-docs"});
    port = await new Promise(resolve => server.listen(0, () => resolve((server.address() as AddressInfo).port)));

    expect(getSwaggerDocument(MovedApp, "/api-docs")).toBeTruthy();
    expect(getSwaggerDocument(MovedApp, "/docs")).toBeUndefined();
    expect((await fetchUrl(`http://localhost:${port}/api-docs/openapi.json`)).status).toBe(200);
    expect((await fetchUrl(`http://localhost:${port}/docs/openapi.json`)).status).toBe(404);
  });
});
