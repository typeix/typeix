import {readFileSync} from "fs";
import * as path from "path";
import {getResponse, Logger, Router} from "@typeix/resty";
import {isString} from "@typeix/utils";
import {OpenApiDocument} from "../schema/openapi-types";
import {toYaml} from "../document/yaml";
import {renderHtml, UiKind} from "./html";

export interface UiOptions {
  /** mount path, defaults to /docs */
  path?: string;
  /** ui to render, defaults to swagger */
  ui?: UiKind;
  /** load ui from a public CDN, defaults to true; false serves swagger-ui-dist from `assets` */
  cdn?: boolean;
  /** directory with swagger-ui-dist assets, defaults to the installed package */
  assets?: string;
  /** expose /openapi.yaml next to /openapi.json */
  yaml?: boolean;
  /** page title, defaults to the document title */
  title?: string;
}

const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".html": "text/html; charset=utf-8"
};

const SAFE_ASSET = /^[A-Za-z0-9._-]+$/;

/**
 * Normalize a mount path: leading slash, no trailing slash
 * @param base
 */
export function normalizeBase(base?: string): string {
  const value = isString(base) && base.length > 0 ? base : "/docs";
  const withLeading = value.charAt(0) === "/" ? value : `/${value}`;
  return withLeading.length > 1 && withLeading.endsWith("/") ? withLeading.slice(0, -1) : withLeading;
}

/**
 * Resolve the swagger-ui-dist asset directory
 * @param assets explicit directory
 */
export function resolveAssetsDir(assets?: string): string | undefined {
  if (isString(assets) && assets.length > 0) {
    return assets;
  }
  try {
    return path.dirname(require.resolve("swagger-ui-dist/package.json"));
  } catch {
    return undefined;
  }
}

/**
 * Register documentation routes on a live Router.
 *
 * Routes are appended after application routes, so an application path always
 * wins over the documentation mount point.
 *
 * @param router
 * @param document
 * @param options
 * @param logger
 */
export function registerSwaggerRoutes(
  router: Router,
  document: OpenApiDocument,
  options: UiOptions = {},
  logger?: Logger
): void {
  const base = normalizeBase(options.path);
  const title = isString(options.title) ? options.title : document.info.title;

  router.get(`${base}/openapi.json`, injector => {
    getResponse(injector).setHeader("Content-Type", "application/json; charset=utf-8");
    return document;
  });

  if (options.yaml === true) {
    const yaml = toYaml(document);
    router.get(`${base}/openapi.yaml`, injector => {
      getResponse(injector).setHeader("Content-Type", "application/yaml; charset=utf-8");
      return yaml;
    });
  }

  const kind: UiKind = options.ui ?? "swagger";
  if (kind === "none") {
    return;
  }
  const cdn = options.cdn !== false;
  const html = renderHtml(kind, {
    title,
    specUrl: `${base}/openapi.json`,
    base,
    cdn
  });
  router.get(base, injector => {
    getResponse(injector).setHeader("Content-Type", "text/html; charset=utf-8");
    return html;
  });

  if (!cdn && kind === "swagger") {
    const assetsDir = resolveAssetsDir(options.assets);
    if (!assetsDir) {
      throw new Error(
        "@typeix/resty-swagger: ui assets are self hosted but swagger-ui-dist is not installed, " +
        "run `npm i swagger-ui-dist` or enable cdn mode"
      );
    }
    router.get(`${base}/<asset>`, (injector, route) => {
      const asset = route.params.asset;
      if (!SAFE_ASSET.test(asset)) {
        getResponse(injector).statusCode = 404;
        return {message: `Not found: ${asset}`};
      }
      const file = path.join(assetsDir, asset);
      try {
        const content = readFileSync(file);
        getResponse(injector).setHeader(
          "Content-Type",
          CONTENT_TYPES[path.extname(asset).toLowerCase()] ?? "application/octet-stream"
        );
        return content;
      } catch {
        getResponse(injector).statusCode = 404;
        return {message: `Not found: ${asset}`};
      }
    });
  }

  for (const routePath of Object.keys(document.paths)) {
    if (routePath === base || routePath.indexOf(`${base}/`) === 0) {
      logger?.warn(`Application route ${routePath} is shadowed by the Swagger mount path ${base}`);
    }
  }
}
