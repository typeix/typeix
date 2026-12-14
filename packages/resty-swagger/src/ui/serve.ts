import * as path from "path";
import {
  createRouteDefinition,
  createRouteHandler,
  GET,
  Injector,
  Logger,
  SyncInjector,
  RouteDefinition,
  Router,
  ServerConfig,
  SERVER_CONFIG
} from "@typeix/resty";
import {isString} from "@typeix/utils";
import {IProvider} from "@typeix/di";
import {OpenApiDocument} from "../schema/openapi-types";
import {toYaml} from "../document/yaml";
import {renderHtml, UiKind} from "./html";
import {SwaggerEndpoints, SWAGGER_DOCUMENT, SWAGGER_MOUNT, SwaggerMount} from "./endpoints";

export interface UiOptions {
  /** mount path, defaults to /docs */
  path?: string;
  /** ui to render, defaults to swagger */
  ui?: UiKind;
  /** load ui from a public cdn, defaults to true; false serves swagger-ui-dist from `assets` */
  cdn?: boolean;
  /** directory with swagger-ui-dist assets, defaults to the installed package */
  assets?: string;
  /** expose /openapi.yaml next to /openapi.json */
  yaml?: boolean;
  /** page title, defaults to the document title */
  title?: string;
}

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
 * Build a route definition for one documentation endpoint.
 *
 * `createRouteDefinition` requires the endpoint class to carry `@Controller`, and the
 * per mount values are injected as per controller providers, so two mounts of the same
 * server each serve their own document.
 *
 * @param propertyKey which endpoint method to register
 * @param document
 * @param mount
 */
export function createSwaggerRouteDefinition(
  propertyKey: "spec" | "yaml" | "page" | "asset",
  document: OpenApiDocument,
  mount: SwaggerMount
): RouteDefinition {
  const providers: Array<IProvider> = [
    {provide: SWAGGER_DOCUMENT, useValue: document},
    {provide: SWAGGER_MOUNT, useValue: mount}
  ];
  const definition = createRouteDefinition({name: propertyKey, decorator: GET}, SwaggerEndpoints);
  definition.controller.metadata = {...definition.controller.metadata, providers};
  return definition;
}

/**
 * Register documentation routes on a live Router.
 *
 * Routes go through `createRouteHandler`, the same path an application controller takes, so
 * request interceptors and `@OnError` run for them. Plain handlers registered through
 * `router.get(path, handler)` bypass that pipeline entirely.
 *
 * Routes are appended after application routes, so an application path always wins over the
 * documentation mount point.
 *
 * @param router
 * @param document
 * @param options
 * @param logger
 * @param injector route level injector, normally the root module injector
 */
export function registerSwaggerRoutes(
  router: Router,
  document: OpenApiDocument,
  options: UiOptions = {},
  logger?: Logger,
  injector?: Injector | SyncInjector,
  documentSource?: () => OpenApiDocument
): void {
  /** reuse the application configuration so global interceptors cover the docs routes */
  const serverConfig: ServerConfig | undefined = injector?.has(SERVER_CONFIG) ?
    injector.get(SERVER_CONFIG) :
    undefined;
  const base = normalizeBase(options.path);
  const title = isString(options.title) ? options.title : document.info.title;
  const kind: UiKind = options.ui ?? "swagger";
  const cdn = options.cdn !== false;
  const mount: SwaggerMount = {
    base,
    title,
    html: renderHtml(kind, {
      title,
      specUrl: `${base}/openapi.json`,
      base,
      cdn
    }),
    yaml: options.yaml === true ? toYaml(document) : undefined,
    assetsDir: !cdn && kind === "swagger" ? resolveAssetsDir(options.assets) : undefined,
    documentSource
  };

  const add = (endpoint: "spec" | "yaml" | "page" | "asset", routePath: string): void => {
    const definition = createSwaggerRouteDefinition(endpoint, document, mount);
    router.get(routePath, createRouteHandler(definition, serverConfig), injector as Injector);
  };

  add("spec", `${base}/openapi.json`);
  if (options.yaml === true) {
    add("yaml", `${base}/openapi.yaml`);
  }
  if (kind !== "none") {
    add("page", base);
    if (mount.assetsDir !== undefined) {
      add("asset", `${base}/<asset>`);
    } else if (!cdn && kind === "swagger") {
      throw new Error(
        "@typeix/resty-swagger: ui assets are self hosted but swagger-ui-dist is not installed, " +
        "run `npm i swagger-ui-dist` or enable cdn mode"
      );
    }
  }

  for (const routePath of Object.keys(document.paths)) {
    if (routePath === base || routePath.indexOf(`${base}/`) === 0) {
      logger?.warn(`Application route ${routePath} is shadowed by the Swagger mount path ${base}`);
    }
  }
}
