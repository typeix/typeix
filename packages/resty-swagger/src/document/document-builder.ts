import {isArray, isDefined, isString} from "@typeix/utils";
import {OpenApiDocument, PathItemObject, SecuritySchemeObject} from "../schema/openapi-types";
import {SchemaRegistry} from "../schema/schema-registry";
import {getProviderClass} from "../helpers/metadata";
import {buildOperation, OperationContext, RouteLike} from "./operation-builder";
import {Diagnostics, IDiagnostic} from "./diagnostics";
import {DocumentOptions} from "./options";

/**
 * Diagnostics are attached to the document under a symbol, JSON serialization ignores them
 */
export const SWAGGER_DIAGNOSTICS = Symbol.for("@typeix:resty-swagger:diagnostics");

/**
 * Read generation diagnostics of a document
 * @param document
 */
export function getDiagnostics(document: OpenApiDocument): Array<IDiagnostic> {
  return (document as any)[SWAGGER_DIAGNOSTICS] ?? [];
}

function isIncluded(controllerClass: Function, options: DocumentOptions): boolean {
  if (isArray(options.include) && options.include.indexOf(controllerClass) === -1) {
    return false;
  }
  if (isArray(options.exclude) && options.exclude.indexOf(controllerClass) !== -1) {
    return false;
  }
  return true;
}

/**
 * Register the bearer scheme automatically when @ApiBearerAuth is used
 * @param paths
 * @param schemes
 * @param diagnostics
 */
function ensureSecuritySchemes(
  paths: Record<string, PathItemObject>,
  schemes: Record<string, SecuritySchemeObject>,
  diagnostics: Diagnostics
): void {
  const used = new Set<string>();
  for (const item of Object.keys(paths).map(key => paths[key])) {
    for (const method of Object.keys(item)) {
      const security = item[method].security;
      if (isArray(security)) {
        security.forEach(requirement => Object.keys(requirement).forEach(name => used.add(name)));
      }
    }
  }
  for (const name of used) {
    if (isDefined(schemes[name])) {
      continue;
    }
    if (name === "bearer" || name === "bearerAuth") {
      schemes[name] = {type: "http", scheme: "bearer", bearerFormat: "JWT"};
    } else {
      diagnostics.warn("security", `security scheme "${name}" is used but not defined, add it to securitySchemes`);
    }
  }
}

/**
 * Build an OpenAPI document from route definitions
 * @param definitions
 * @param options
 */
export function buildDocument(
  definitions: Array<RouteLike>,
  options: DocumentOptions = {}
): OpenApiDocument {
  const diagnostics = new Diagnostics();
  const registry = new SchemaRegistry(message => diagnostics.warn("schema", message));
  const context: OperationContext = {
    registry,
    diagnostics,
    options,
    operationIds: new Map<string, number>()
  };
  const paths: Record<string, PathItemObject> = {};
  for (const definition of isArray(definitions) ? definitions : []) {
    const controllerClass = getProviderClass(definition.controller.provider);
    if (!isIncluded(controllerClass, options)) {
      continue;
    }
    const built = buildOperation(definition, context);
    if (!built) {
      continue;
    }
    const item = paths[built.path] ?? {};
    if (isDefined(item[built.method])) {
      diagnostics.warn(
        "route",
        `duplicate route ${built.method.toUpperCase()} ${built.path}, keeping the first definition`
      );
      continue;
    }
    item[built.method] = built.operation;
    paths[built.path] = item;
  }
  if (isString(options.stripPathPrefix) && !context.strippedCount && Object.keys(paths).length > 0) {
    diagnostics.warn(
      "path",
      `stripPathPrefix "${options.stripPathPrefix}" did not match any documented route, paths were kept as is`
    );
  }
  const schemas = registry.getSchemas();
  const securitySchemes: Record<string, SecuritySchemeObject> = {...(options.securitySchemes ?? {})};
  ensureSecuritySchemes(paths, securitySchemes, diagnostics);
  const document: OpenApiDocument = {
    openapi: options.specVersion ?? "3.1.0",
    info: {
      title: options.info?.title ?? "API",
      version: options.info?.version ?? "1.0.0"
    },
    paths
  };
  if (isString(options.info?.description)) {
    document.info.description = options.info.description;
  }
  if (isArray(options.servers) && options.servers.length > 0) {
    document.servers = options.servers;
  }
  if (isArray(options.tags) && options.tags.length > 0) {
    document.tags = options.tags;
  }
  if (isArray(options.security) && options.security.length > 0) {
    document.security = options.security;
  }
  const components: Record<string, any> = {};
  if (Object.keys(schemas).length > 0) {
    components.schemas = schemas;
  }
  if (Object.keys(securitySchemes).length > 0) {
    components.securitySchemes = securitySchemes;
  }
  if (Object.keys(components).length > 0) {
    document.components = components;
  }
  Object.defineProperty(document, SWAGGER_DIAGNOSTICS, {
    value: diagnostics.all,
    enumerable: false,
    configurable: true
  });
  if (options.strict === true && !diagnostics.empty) {
    throw new Error(`@typeix/resty-swagger: document generation produced diagnostics:\n${diagnostics.toString()}`);
  }
  return document;
}
