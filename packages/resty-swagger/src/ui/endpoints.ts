import {readFileSync} from "fs";
import * as path from "path";
import type {
  IResolvedRoute
} from "@typeix/resty";
import {
  Controller,
  GET,
  getResponse,
  Inject,
  Injector,
  ResolvedRoute
} from "@typeix/resty";
import {isString} from "@typeix/utils";
import {toYaml} from "../document/yaml";
import type {OpenApiDocument} from "../schema/openapi-types";

/**
 * Provider token holding the document served by a mount.
 *
 * An interface type is erased at runtime, so the token has to be explicit.
 * @since 9.0.0
 */
export const SWAGGER_DOCUMENT = "SWAGGER_DOCUMENT";

/**
 * Provider token holding the resolved mount options
 * @since 9.0.0
 */
export const SWAGGER_MOUNT = "SWAGGER_MOUNT";

/**
 * @since 9.0.0
 * @interface
 * @name SwaggerMount
 *
 * @description
 * Everything one documentation mount needs at request time
 */
export interface SwaggerMount {
  base: string;
  title: string;
  html: string;
  yaml?: string;
  /** self hosted assets directory, undefined when the ui is loaded from a cdn */
  assetsDir?: string;
  /**
   * Optional live document source. When present the spec (and YAML) endpoints ask it on every
   * request, so a protocol piped after `pipeSwagger` is reflected without re-mounting.
   */
  documentSource?: () => OpenApiDocument;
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
 * Documentation endpoints as real controller methods.
 *
 * This class is never listed in a module `controllers` array, so `pipeServer` does not
 * register it. Each mount registers the methods it needs itself through
 * `createRouteHandler`, which is what puts these endpoints into the normal resty pipeline:
 * interceptors (authentication, authorization), `@OnError` and per controller providers.
 *
 * A plain handler registered with `router.get(path, handler)` skips all of that, which used
 * to leave the documentation endpoints outside any security filter chain.
 *
 * @since 9.0.0
 */
@Controller({path: ""})
export class SwaggerEndpoints {

  @Inject() private injector: Injector;
  @Inject(SWAGGER_DOCUMENT) private document: OpenApiDocument;
  @Inject(SWAGGER_MOUNT) private mount: SwaggerMount;
  @ResolvedRoute() private route: IResolvedRoute;

  @GET()
  spec(): OpenApiDocument {
    getResponse(this.injector).setHeader("Content-Type", "application/json; charset=utf-8");
    return this.mount.documentSource !== undefined ? this.mount.documentSource() : this.document;
  }

  @GET()
  yaml(): string {
    getResponse(this.injector).setHeader("Content-Type", "application/yaml; charset=utf-8");
    if (this.mount.documentSource !== undefined) {
      return toYaml(this.mount.documentSource());
    }
    return this.mount.yaml ?? "";
  }

  @GET()
  page(): string {
    getResponse(this.injector).setHeader("Content-Type", "text/html; charset=utf-8");
    return this.mount.html;
  }

  @GET()
  asset(): any {
    const response = getResponse(this.injector);
    const asset = this.route?.params?.asset;
    if (!isString(asset) || !SAFE_ASSET.test(asset) || !isString(this.mount.assetsDir)) {
      response.statusCode = 404;
      return {message: `Not found: ${asset}`};
    }
    const file = path.join(this.mount.assetsDir, asset);
    try {
      const content = readFileSync(file);
      response.setHeader(
        "Content-Type",
        CONTENT_TYPES[path.extname(asset).toLowerCase()] ?? "application/octet-stream"
      );
      return content;
    } catch {
      response.statusCode = 404;
      return {message: `Not found: ${asset}`};
    }
  }
}
