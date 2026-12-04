import {mkdtempSync, writeFileSync} from "fs";
import {tmpdir} from "os";
import * as path from "path";
import {ServerResponse} from "http";
import {Injector} from "@typeix/di";
import {Router} from "@typeix/router";
import {escapeHtml, renderHtml} from "./html";
import {normalizeBase, registerSwaggerRoutes, resolveAssetsDir} from "./serve";
import {OpenApiDocument} from "../schema/openapi-types";

const DOCUMENT: OpenApiDocument = {
  openapi: "3.1.0",
  info: {title: "Users <API>", version: "1.0.0"},
  paths: {"/users": {get: {responses: {"200": {description: "OK"}}}}}
};

interface RegisteredRoute {
  path: string;
  handler: (injector: Injector, route: any) => any;
}

function fakeRouter(): {router: Router; routes: Array<RegisteredRoute>} {
  const routes: Array<RegisteredRoute> = [];
  const router = {
    get: (routePath: string, handler: (injector: Injector, route: any) => any) => {
      routes.push({path: routePath, handler});
      return router;
    }
  } as any;
  return {router, routes};
}

function fakeInjector(): {injector: Injector; response: any} {
  const response: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    }
  };
  const injector = new Injector();
  injector.set(ServerResponse, response);
  return {injector, response};
}

describe("ui", () => {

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

  it("should register json, yaml, html and no ui routes", () => {
    const all = fakeRouter();
    registerSwaggerRoutes(all.router, DOCUMENT, {path: "/docs", yaml: true});
    expect(all.routes.map(route => route.path)).toEqual([
      "/docs/openapi.json",
      "/docs/openapi.yaml",
      "/docs"
    ]);
    const none = fakeRouter();
    registerSwaggerRoutes(none.router, DOCUMENT, {path: "/docs", ui: "none"});
    expect(none.routes.map(route => route.path)).toEqual(["/docs/openapi.json"]);
  });

  it("should serve the document and the page", () => {
    const {router, routes} = fakeRouter();
    registerSwaggerRoutes(router, DOCUMENT, {path: "/docs", yaml: true, ui: "swagger", cdn: true});
    const json = fakeInjector();
    expect(routes[0].handler(json.injector, {params: {}})).toBe(DOCUMENT);
    expect(json.response.headers["Content-Type"]).toContain("application/json");
    const yaml = fakeInjector();
    expect(routes[1].handler(yaml.injector, {params: {}})).toContain("openapi:");
    const html = fakeInjector();
    expect(routes[2].handler(html.injector, {params: {}})).toContain("swagger-ui");
    expect(html.response.headers["Content-Type"]).toContain("text/html");
  });

  it("should serve self hosted assets and reject traversal", () => {
    const assets = mkdtempSync(path.join(tmpdir(), "resty-swagger-"));
    writeFileSync(path.join(assets, "swagger-ui.css"), "body{}", "utf8");
    const {router, routes} = fakeRouter();
    registerSwaggerRoutes(router, DOCUMENT, {path: "/docs", ui: "swagger", cdn: false, assets});
    const assetRoute = routes.find(route => route.path === "/docs/<asset>");
    expect(assetRoute).toBeDefined();
    const hit = fakeInjector();
    const content = assetRoute.handler(hit.injector, {params: {asset: "swagger-ui.css"}});
    expect(Buffer.isBuffer(content)).toBe(true);
    expect(hit.response.headers["Content-Type"]).toContain("text/css");
    const missing = fakeInjector();
    expect(assetRoute.handler(missing.injector, {params: {asset: "missing.css"}}))
      .toEqual({message: "Not found: missing.css"});
    expect(missing.response.statusCode).toBe(404);
    const traversal = fakeInjector();
    assetRoute.handler(traversal.injector, {params: {asset: "../secret"}});
    expect(traversal.response.statusCode).toBe(404);
  });

  it("should warn when an application route is shadowed", () => {
    const warnings: Array<string> = [];
    const {router} = fakeRouter();
    registerSwaggerRoutes(
      router,
      {openapi: "3.1.0", info: {title: "x", version: "1"}, paths: {"/docs/custom": {}}},
      {path: "/docs"},
      {warn: (message: string) => warnings.push(message)} as any
    );
    expect(warnings[0]).toContain("shadowed");
  });
});
