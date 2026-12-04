import {mkdtempSync, readFileSync} from "fs";
import {tmpdir} from "os";
import * as path from "path";
import {SwaggerModule} from "./swagger-module";
import {OpenApiDocument} from "./schema/openapi-types";

const DOCUMENT: OpenApiDocument = {
  openapi: "3.1.0",
  info: {title: "Users API", version: "1.0.0"},
  paths: {
    "/users": {
      get: {
        tags: ["users"],
        responses: {"200": {description: "OK"}}
      }
    }
  }
};

describe("SwaggerModule", () => {

  it("should build a document from definitions", () => {
    const document = SwaggerModule.createDocumentFromDefinitions([]);
    expect(document.openapi).toBe("3.1.0");
    expect(document.info).toEqual({title: "API", version: "1.0.0"});
    expect(document.paths).toEqual({});
    expect(document.components).toBeUndefined();
  });

  it("should serialize to yaml", () => {
    expect(SwaggerModule.toYaml(DOCUMENT)).toContain("\"/users\":");
  });

  it("should write a json document", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "resty-swagger-"));
    const file = path.join(dir, "openapi.json");
    expect(await SwaggerModule.writeDocument(DOCUMENT, file)).toBe(file);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(DOCUMENT);
  });

  it("should write a yaml document", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "resty-swagger-"));
    const file = path.join(dir, "openapi.yaml");
    await SwaggerModule.writeDocument(DOCUMENT, file);
    expect(readFileSync(file, "utf8").indexOf("openapi: \"3.1.0\"")).toBe(0);
  });
});
