import {getMetadata} from "@typeix/metadata";
import {isString} from "@typeix/utils";
import type {SwaggerServerConfig} from "../servers/server";
import type {UiKind} from "../ui/html";

/**
 * @since 9.6.0
 * @constant
 * @name SWAGGER_CONFIGURATION
 *
 * @description
 * Metadata key the decorator publishes under.
 *
 * Read with `getMetadata`, which answers `undefined` when the class carries no configuration, rather
 * than `getClassMetadata`, which throws.
 */
export const SWAGGER_CONFIGURATION = "@typeix:swagger:configuration";

/** ui kinds `@SwaggerConfiguration` accepts */
const UI_KINDS: Array<UiKind> = ["swagger", "scalar", "redoc", "none"];
const SPEC_VERSIONS: Array<string> = ["3.0.3", "3.1.0"];

/**
 * Reject a configuration that cannot work, at class definition time.
 *
 * The type system already covers the shape; this catches the values TypeScript cannot see - a mount
 * path that is not a string, a ui kind that has no renderer. A failure here happens at boot, next to
 * the declaration that caused it.
 *
 * @param config the configuration to check
 * @throws Error naming the option that is wrong
 */
function verifyConfiguration(config: SwaggerServerConfig): void {
  const fail = (option: string, problem: string): never => {
    throw new Error(`@SwaggerConfiguration: ${option} ${problem}`);
  };
  if (config.path !== undefined && (!isString(config.path) || config.path === "")) {
    fail("path", `must be a non empty string, received ${JSON.stringify(config.path)}`);
  }
  if (config.ui !== undefined && UI_KINDS.indexOf(config.ui) === -1) {
    fail("ui", `must be one of ${UI_KINDS.join(", ")}, received "${config.ui}"`);
  }
  if (config.specVersion !== undefined && SPEC_VERSIONS.indexOf(config.specVersion) === -1) {
    fail("specVersion", `must be one of ${SPEC_VERSIONS.join(", ")}, received "${config.specVersion}"`);
  }
  for (const option of ["cdn", "yaml", "strict"] as const) {
    if (config[option] !== undefined && typeof config[option] !== "boolean") {
      fail(option, `must be a boolean, received ${JSON.stringify(config[option])}`);
    }
  }
  for (const option of ["title", "assets", "stripPathPrefix"] as const) {
    if (config[option] !== undefined && !isString(config[option])) {
      fail(option, `must be a string, received ${JSON.stringify(config[option])}`);
    }
  }
  if (config.info !== undefined) {
    if (config.info === null || typeof config.info !== "object") {
      fail("info", `must be an object, received ${JSON.stringify(config.info)}`);
    }
    for (const key of ["title", "version", "description"] as const) {
      if (config.info[key] !== undefined && !isString(config.info[key])) {
        fail(`info.${key}`, `must be a string, received ${JSON.stringify(config.info[key])}`);
      }
    }
  }
  if (config.servers !== undefined) {
    if (!Array.isArray(config.servers)) {
      fail("servers", `must be an array, received ${JSON.stringify(config.servers)}`);
    }
    config.servers.forEach((server, index) => {
      if (server === null || typeof server !== "object" || !isString(server.url) || server.url === "") {
        fail(`servers[${index}]`, "must be an object with a non empty url");
      }
    });
  }
  if (config.tags !== undefined) {
    if (!Array.isArray(config.tags)) {
      fail("tags", `must be an array, received ${JSON.stringify(config.tags)}`);
    }
    config.tags.forEach((tag, index) => {
      if (tag === null || typeof tag !== "object" || !isString(tag.name) || tag.name === "") {
        fail(`tags[${index}]`, "must be an object with a non empty name");
      }
    });
  }
  if (config.security !== undefined && !Array.isArray(config.security)) {
    fail("security", `must be an array, received ${JSON.stringify(config.security)}`);
  }
  if (config.securitySchemes !== undefined) {
    if (config.securitySchemes === null || typeof config.securitySchemes !== "object" || Array.isArray(config.securitySchemes)) {
      fail("securitySchemes", "must be an object keyed by scheme name");
    }
  }
  for (const option of ["include", "exclude"] as const) {
    if (config[option] !== undefined) {
      if (!Array.isArray(config[option])) {
        fail(option, "must be an array of controller classes");
      }
      config[option].forEach((item, index) => {
        if (typeof item !== "function") {
          fail(`${option}[${index}]`, `must be a controller class, received ${JSON.stringify(item)}`);
        }
      });
    }
  }
  if (config.includePathPrefix !== undefined) {
    const prefixes = Array.isArray(config.includePathPrefix) ? config.includePathPrefix : [config.includePathPrefix];
    if (prefixes.length === 0 || prefixes.some(prefix => !isString(prefix) || prefix === "")) {
      fail("includePathPrefix", "must be a non empty string or an array of them");
    }
  }
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name SwaggerConfiguration
 *
 * @description
 * Declare the OpenAPI document and ui configuration on the root module.
 *
 * `pipeSwagger(server, Application)` then takes no configuration at all, which keeps the bootstrap
 * free of documentation options and puts them next to the rest of the application's declarations -
 * the same shape `@GraphQLConfiguration`, `@StompConfiguration` and `@GrpcConfiguration` use.
 *
 * The decorator belongs on the class passed to **both** `pipeServer` and `pipeSwagger`. Applying it
 * to a feature module has no effect, because `pipeSwagger` only reads the root module.
 *
 * `pipeSwagger(server, Class, config)` still accepts an explicit object. It is merged over the
 * decorator's values, which is what makes a second mount on another path, or a staging build that
 * must drop a scheme, possible without touching the class.
 *
 * @param config document and ui configuration
 * @returns `ClassDecorator`
 * @throws Error at declaration time for a value that cannot work
 *
 * @example
 * \@SwaggerConfiguration({
 *   path: "/docs",
 *   info: {title: "Billing API", version: "2.0.0"},
 *   securitySchemes: {bearerAuth: {type: "http", scheme: "bearer"}}
 * })
 * \@RootModule({shared_providers: [], controllers: []})
 * class Application {}
 *
 * const server = createServer();
 * await pipeServer(server, Application);
 * await pipeSwagger(server, Application);
 */
export function SwaggerConfiguration(config: SwaggerServerConfig = {}): ClassDecorator {
  if (config === null || typeof config !== "object") {
    throw new Error("@SwaggerConfiguration: configuration must be an object");
  }
  verifyConfiguration(config);
  return (target: Function): void => {
    /**
     * A copy of the literal with `info` and `securitySchemes` replaced by fresh objects, so adding or
     * removing a top level key, or one entry of either map, after the class is defined cannot reach
     * pipeSwagger. The values inside those maps are shared, which is enough: a scheme object or an
     * info field is written once, at the declaration site.
     */
    Reflect.defineMetadata(
      SWAGGER_CONFIGURATION,
      {
        ...config,
        info: config.info === undefined ? undefined : {...config.info},
        securitySchemes:
          config.securitySchemes === undefined ? undefined : {...config.securitySchemes}
      },
      target
    );
  };
}

/**
 * @since 9.6.0
 * @function
 * @name swaggerConfigurationOf
 *
 * @description
 * The configuration declared by `@SwaggerConfiguration`, if any.
 *
 * @param target the root module class
 * @returns the declared configuration, or `undefined` when the decorator is absent
 */
export function swaggerConfigurationOf(target: Function): SwaggerServerConfig | undefined {
  return getMetadata(SWAGGER_CONFIGURATION, target) as SwaggerServerConfig | undefined;
}

/**
 * @since 9.6.0
 * @function
 * @name mergeSwaggerConfiguration
 *
 * @description
 * Combine the declared configuration with an explicit one.
 *
 * The explicit object wins per key. `info` and `securitySchemes` are keyed maps, so they merge one
 * level deeper: an argument that only sets `info.version` keeps the declared `title`. Arrays -
 * `servers`, `tags`, `security`, `include`, `exclude` - are replaced whole, because their content is
 * the point: a declared server list paired with an explicit one would serve half of each.
 *
 * @param declared configuration from `@SwaggerConfiguration`
 * @param explicit configuration passed to `pipeSwagger`
 * @returns the effective configuration
 */
export function mergeSwaggerConfiguration(
  declared: SwaggerServerConfig | undefined,
  explicit: Partial<SwaggerServerConfig> | undefined
): Partial<SwaggerServerConfig> {
  if (declared === undefined && explicit === undefined) {
    return {};
  }
  const base = {...(declared ?? {})};
  const other = explicit ?? {};
  const merged: Partial<SwaggerServerConfig> = {...base, ...other};
  if (base.info !== undefined || other.info !== undefined) {
    merged.info = {...(base.info ?? {}), ...(other.info ?? {})};
  }
  if (base.securitySchemes !== undefined || other.securitySchemes !== undefined) {
    merged.securitySchemes = {...(base.securitySchemes ?? {}), ...(other.securitySchemes ?? {})};
  }
  return merged;
}
