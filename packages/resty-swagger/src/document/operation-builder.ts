import {
  Body,
  getRoutePath,
  Produces,
  Query,
  ResponseSchema,
  RouteDocumentation
} from "@typeix/resty";
import {IMetadata} from "@typeix/metadata";
import {isArray, isDefined, isFunction, isNumber, isObject, isString} from "@typeix/utils";
import {
  ApiBody,
  ApiBodyOptions,
  ApiExcludeController,
  ApiExcludeEndpoint,
  ApiHeader,
  ApiOperation,
  ApiOperationOptions,
  ApiParam,
  ApiParamOptions,
  ApiProduces,
  ApiQuery,
  ApiResponse,
  ApiResponseOptions,
  ApiSecurity,
  ApiTags
} from "../decorators";
import {
  SchemaObject,
  OperationObject,
  ParameterObject,
  RequestBodyObject,
  ResponseObject
} from "../schema/openapi-types";
import {SchemaRegistry} from "../schema/schema-registry";
import {schemaToJsonSchema} from "../schema/standard-schema";
import {enumValues, resolveSchema, resolveTypeArg} from "../schema/type-resolver";
import {findAllDecorators, findDecorator, getDesignParamTypes, getDesignReturnType, getProviderClass} from "../helpers/metadata";
import {convertPath, ConvertedPath, matchesPathPrefix, stripPathPrefix} from "./path-converter";
import {Diagnostics} from "./diagnostics";
import {DocumentOptions} from "./options";

/**
 * Structural view of @typeix/resty module and controller metadata, declared
 * locally so both scanners can share it without depending on decorator internals
 */
export interface ModuleMetadataLike {
  [key: string]: any;

  path?: string;
  controllers?: Array<any>;
  imports?: Array<any>;
}

export interface ControllerMetadataLike {
  [key: string]: any;

  path?: string;
}

/**
 * Route definition shape shared by the runtime scanner (@typeix/resty
 * getRouteDefinitions) and the static scanner, so both produce the same document.
 */
export interface RouteLike {
  module?: {provider: any; metadata: ModuleMetadataLike};
  controller: {provider: any; metadata: ControllerMetadataLike};
  allControllerMetadata: Array<IMetadata>;
  method: IMetadata;
  path?: string;
  /** protocol that owns the route, when it came from a protocol pipe descriptor */
  protocol?: string;
  /** optional hints a protocol pipe attached to the descriptor */
  documentation?: RouteDocumentation;
}

export interface OperationContext {
  registry: SchemaRegistry;
  diagnostics: Diagnostics;
  options: DocumentOptions;
  operationIds: Map<string, number>;
  /** number of routes whose path was rewritten by stripPathPrefix */
  strippedCount?: number;
}

export interface BuiltOperation {
  path: string;
  method: string;
  operation: OperationObject;
}

const METHOD_NAMES = ["get", "post", "put", "delete", "patch", "head", "options", "trace", "connect"];

/**
 * Handler parameter types contributed by the framework, never documented as payload
 */
const IGNORED_PARAM_TYPE_NAMES = new Set([
  "IncomingMessage",
  "ServerResponse",
  "Http2ServerRequest",
  "Http2ServerResponse",
  "Injector",
  "SyncInjector",
  "FakeIncomingMessage",
  "FakeServerResponse",
  "Buffer",
  "Array",
  "Object",
  "Function",
  "Promise",
  "String",
  "Number",
  "Boolean",
  "BigInt",
  "Date"
]);

/**
 * Verbs that may carry a request body.
 *
 * A `DELETE` payload has no defined semantics and a proxy may strip it, but it is not forbidden and
 * resty delivers it to `@Body()`, so the document must not pretend otherwise. `GET`, `HEAD`,
 * `OPTIONS`, `TRACE` and `CONNECT` are deliberately absent: a body there is meaningless, and OpenAPI
 * tooling disables the field.
 */
const BODY_METHODS = ["post", "put", "patch", "delete"];

const DEFAULT_DESCRIPTIONS: Record<string, string> = {
  "200": "OK",
  "201": "Created",
  "202": "Accepted",
  "204": "No Content",
  "400": "Bad Request",
  "401": "Unauthorized",
  "403": "Forbidden",
  "404": "Not Found",
  "409": "Conflict",
  "422": "Unprocessable Entity",
  "500": "Internal Server Error"
};

/**
 * Shape produced by Router.requestHandler on failure
 * @see @typeix/router Router#requestHandler
 */
const ERROR_RESPONSE_SCHEMA: SchemaObject = {
  type: "object",
  properties: {
    message: {type: "string"},
    stack: {type: "array", items: {type: "string"}},
    request: {
      type: "object",
      properties: {
        method: {type: "string"},
        url: {type: "string"},
        headers: {type: "object", additionalProperties: {type: "string"}}
      }
    },
    statusCode: {type: "number"}
  }
};

function hasContent(schema: SchemaObject): boolean {
  return isObject(schema) && Object.keys(schema).length > 0;
}

function defaultDescription(status: string): string {
  return DEFAULT_DESCRIPTIONS[status] ?? "Response";
}

function contentTypeOf(schema: SchemaObject): string {
  return schema.format === "binary" ? "application/octet-stream" : "application/json";
}

/**
 * Build one operation, returns undefined when the route must be skipped
 * @param definition
 * @param context
 */
export function buildOperation(definition: RouteLike, context: OperationContext): BuiltOperation | undefined {
  const controllerClass = getProviderClass(definition.controller.provider);
  const controllerName = controllerClass?.name ?? "Controller";
  const methodKey = String(definition.method.propertyKey);
  const decoratorName = definition.method.decorator?.name ?? "";
  if (decoratorName === "OnError") {
    return undefined;
  }
  const httpMethod = decoratorName.toLowerCase();
  if (METHOD_NAMES.indexOf(httpMethod) === -1) {
    context.diagnostics.warn("method", `${controllerName}.${methodKey}: unsupported method decorator "${decoratorName}"`);
    return undefined;
  }
  const records = definition.allControllerMetadata;
  const methodRecords = records.filter(item => item.propertyKey === definition.method.propertyKey);
  if (findDecorator(records, ApiExcludeController) || findDecorator(methodRecords, ApiExcludeEndpoint)) {
    return undefined;
  }
  if (definition.documentation?.hidden === true) {
    return undefined;
  }
  let routePath = isString(definition.path) ?
    definition.path :
    getRoutePath(definition as any, definition.module?.metadata?.path);
  if (!matchesPathPrefix(routePath, context.options.includePathPrefix)) {
    return undefined;
  }
  if (isString(context.options.stripPathPrefix)) {
    const stripped = stripPathPrefix(routePath, context.options.stripPathPrefix);
    if (stripped !== routePath) {
      context.strippedCount = (context.strippedCount ?? 0) + 1;
      routePath = stripped;
    }
  }
  const converted = convertPath(routePath);
  if (!converted.expressible) {
    context.diagnostics.warn(
      "path",
      `${controllerName}.${methodKey}: route "${routePath}" skipped, ${converted.reason}`
    );
    return undefined;
  }
  const operationMeta = findDecorator(methodRecords, ApiOperation)?.args as ApiOperationOptions | undefined;
  const descriptorDocs = definition.documentation;
  const operation: OperationObject = {
    tags: buildTags(records, controllerName),
    responses: {}
  };
  if (isString(operationMeta?.summary)) {
    operation.summary = operationMeta.summary;
  } else if (isString(descriptorDocs?.summary)) {
    operation.summary = descriptorDocs.summary;
  }
  if (isString(operationMeta?.description)) {
    operation.description = operationMeta.description;
  } else if (isString(descriptorDocs?.description)) {
    operation.description = descriptorDocs.description;
  }
  if (operationMeta?.deprecated === true) {
    operation.deprecated = true;
  }
  if (isArray(operationMeta?.tags) && operationMeta.tags.length > 0) {
    operation.tags = operationMeta.tags.slice();
  } else if (isArray(descriptorDocs?.tags) && descriptorDocs.tags.length > 0) {
    operation.tags = descriptorDocs.tags.slice();
  }
  operation.operationId = uniqueOperationId(
    resolveOperationId(controllerName, methodKey, converted.path, operationMeta, context),
    context
  );
  const parameters = buildParameters(definition, converted, methodRecords, context);
  if (parameters.length > 0) {
    operation.parameters = parameters;
  }
  const requestBody = buildRequestBody(definition, methodRecords, context);
  if (requestBody) {
    operation.requestBody = requestBody;
  }
  operation.responses = buildResponses(definition, methodRecords, context, descriptorDocs?.produces?.[0]);
  const security = findAllDecorators(methodRecords, ApiSecurity)
    .map(record => ({[record.args.name]: isArray(record.args.scopes) ? record.args.scopes : []}));
  if (security.length > 0) {
    operation.security = security;
  }
  return {path: converted.path, method: httpMethod, operation};
}

function buildTags(records: Array<IMetadata>, fallback: string): Array<string> {
  const tags = findDecorator(records, ApiTags)?.args?.tags;
  const values = isArray(tags) ? tags.filter(isString) : [];
  return values.length > 0 ? values : [fallback];
}

function resolveOperationId(
  controllerName: string,
  methodKey: string,
  path: string,
  options: ApiOperationOptions | undefined,
  context: OperationContext
): string {
  if (isString(options?.operationId) && options.operationId.length > 0) {
    return options.operationId;
  }
  if (isFunction(context.options.operationIdFactory)) {
    return context.options.operationIdFactory(controllerName, methodKey, path);
  }
  return `${controllerName}.${methodKey}`;
}

function uniqueOperationId(operationId: string, context: OperationContext): string {
  const count = context.operationIds.get(operationId) ?? 0;
  context.operationIds.set(operationId, count + 1);
  return count === 0 ? operationId : `${operationId}_${count}`;
}

function buildParameters(
  definition: RouteLike,
  converted: ConvertedPath,
  methodRecords: Array<IMetadata>,
  context: OperationContext
): Array<ParameterObject> {
  const controllerName = getProviderClass(definition.controller.provider)?.name ?? "Controller";
  const methodKey = String(definition.method.propertyKey);
  const parameters: Array<ParameterObject> = [];
  const explicitParams = findAllDecorators(methodRecords, ApiParam).map(record => record.args as ApiParamOptions);
  const pathNames = converted.params.map(item => item.name);
  for (const pathParam of converted.params) {
    const explicit = explicitParams.find(item => item.name === pathParam.name);
    const parameter: ParameterObject = {
      name: pathParam.name,
      in: "path",
      required: true,
      schema: parameterSchema(explicit, pathParam.pattern, context)
    };
    if (isString(explicit?.description)) {
      parameter.description = explicit.description;
    }
    if (explicit?.deprecated === true) {
      parameter.deprecated = true;
    }
    if (explicit?.example !== undefined) {
      parameter.example = explicit.example;
    }
    parameters.push(parameter);
  }
  for (const explicit of explicitParams) {
    if (!isString(explicit.name) || pathNames.indexOf(explicit.name) === -1) {
      context.diagnostics.warn(
        "param",
        `${controllerName}.${methodKey}: @ApiParam("${explicit.name}") does not match a parameter of "${converted.path}"`
      );
    }
  }
  for (const record of findAllDecorators(methodRecords, ApiQuery)) {
    const parameter = queryOrHeaderParameter(record.args as ApiParamOptions, "query", controllerName, methodKey, context);
    if (parameter) {
      parameters.push(parameter);
    }
  }
  const declaredQuery = buildDeclaredQuery(definition, methodRecords, context);
  const existingNames = new Set(parameters.filter(item => item.in === "query").map(item => item.name));
  for (const parameter of declaredQuery) {
    if (!existingNames.has(parameter.name)) {
      parameters.push(parameter);
    }
  }
  for (const record of findAllDecorators(methodRecords, ApiHeader)) {
    const parameter = queryOrHeaderParameter(record.args as ApiParamOptions, "header", controllerName, methodKey, context);
    if (parameter) {
      parameters.push(parameter);
    }
  }
  return parameters;
}

function queryOrHeaderParameter(
  options: ApiParamOptions,
  location: "query" | "header",
  controllerName: string,
  methodKey: string,
  context: OperationContext
): ParameterObject | undefined {
  if (!isString(options.name) || options.name.length === 0) {
    context.diagnostics.warn("param", `${controllerName}.${methodKey}: @Api${location === "query" ? "Query" : "Header"} without name`);
    return undefined;
  }
  const parameter: ParameterObject = {
    name: options.name,
    in: location,
    required: options.required === true,
    schema: parameterSchema(options, undefined, context)
  };
  if (isString(options.description)) {
    parameter.description = options.description;
  }
  if (options.deprecated === true) {
    parameter.deprecated = true;
  }
  if (options.example !== undefined) {
    parameter.example = options.example;
  }
  return parameter;
}

function parameterSchema(
  options: ApiParamOptions | undefined,
  pattern: string | undefined,
  context: OperationContext
): SchemaObject {
  if (isObject(options?.schema) && !isArray(options?.schema)) {
    return options.schema;
  }
  let schema: SchemaObject = {type: "string"};
  if (options !== undefined && isDefined(options.type)) {
    schema = resolveSchema(resolveTypeArg(options.type), context.registry);
  }
  if (options !== undefined && isDefined(options.enum)) {
    const values = enumValues(options.enum);
    schema = {type: values.every(isString) ? "string" : "integer", enum: values};
  }
  if (options?.isArray === true) {
    schema = {type: "array", items: schema};
  }
  const paramPattern = isString(options?.pattern) ? options.pattern : pattern;
  if (isString(paramPattern) && paramPattern.length > 0 && schema.type === "string") {
    schema.pattern = paramPattern;
  }
  return schema;
}

/**
 * Query parameters inferred from `@Query()` / `@QuerySchema()`.
 *
 * An object schema is expanded into one OpenAPI query parameter per property; a schema or type
 * that yields no object properties produces no parameters and warns.
 *
 * @param definition the route
 * @param methodRecords metadata of this method
 * @param context registry and diagnostics
 */
function buildDeclaredQuery(
  definition: RouteLike,
  methodRecords: Array<IMetadata>,
  context: OperationContext
): Array<ParameterObject> {
  const controllerName = getProviderClass(definition.controller.provider)?.name ?? "Controller";
  const methodKey = String(definition.method.propertyKey);
  const declaredTypes = getDesignParamTypes(definition.allControllerMetadata, methodKey);
  const parameters: Array<ParameterObject> = [];
  for (const record of methodRecords.filter(item => item.decorator === Query && item.type === "parameter")) {
    const options = isObject(record.args?.options) ? record.args.options : {};
    let schema: SchemaObject | undefined;
    if (options.schema !== undefined) {
      schema = schemaToJsonSchema(options.schema);
      if (schema === undefined) {
        context.diagnostics.warn(
          "query",
          `${controllerName}.${methodKey}: @Query() schema could not be converted to JSON Schema, query is not documented`
        );
        continue;
      }
    } else {
      const type = options.type ?? declaredTypes[record.paramIndex as number];
      if (type !== undefined && type !== Object && type !== Array) {
        schema = resolveSchema(resolveTypeArg(type), context.registry);
      }
    }
    if (schema === undefined || !isObject(schema.properties)) {
      context.diagnostics.warn(
        "query",
        `${controllerName}.${methodKey}: @Query() declares no object properties, query is not documented`
      );
      continue;
    }
    const required = new Set(isArray(schema.required) ? schema.required : []);
    for (const name of Object.keys(schema.properties)) {
      const property = schema.properties[name] as SchemaObject;
      parameters.push({
        name,
        in: "query",
        required: required.has(name),
        schema: property
      });
    }
  }
  return parameters;
}

function buildRequestBody(
  definition: RouteLike,
  methodRecords: Array<IMetadata>,
  context: OperationContext
): RequestBodyObject | undefined {
  const controllerName = getProviderClass(definition.controller.provider)?.name ?? "Controller";
  const methodKey = String(definition.method.propertyKey);
  const explicit = findDecorator(methodRecords, ApiBody)?.args as ApiBodyOptions | undefined;
  if (explicit) {
    let schema: SchemaObject = isObject(explicit.schema) ?
      explicit.schema :
      (isDefined(explicit.type) ? resolveSchema(resolveTypeArg(explicit.type), context.registry) : {});
    if (explicit.isArray === true && schema.type !== "array") {
      schema = {type: "array", items: schema};
    }
    if (!hasContent(schema)) {
      context.diagnostics.warn(
        "body",
        `${controllerName}.${methodKey}: @ApiBody has no type or schema, request body skipped`
      );
      return undefined;
    }
    const media: Record<string, any> = {schema};
    if (explicit.example !== undefined) {
      media.example = explicit.example;
    }
    const body: RequestBodyObject = {
      required: explicit.required !== false,
      content: {[contentTypeOf(schema)]: media}
    };
    if (isString(explicit.description)) {
      body.description = explicit.description;
    }
    return body;
  }
  const declared = declaredBodyOf(definition);
  if (declared !== undefined) {
    const httpMethod = (definition.method.decorator?.name ?? "").toLowerCase();
    if (BODY_METHODS.indexOf(httpMethod) === -1) {
      /**
       * `@Body()` on a GET/HEAD/OPTIONS reads the stream at runtime — the decorator is verb
       * agnostic — but OpenAPI has no request body for those verbs and tooling ignores the field.
       * Reporting it is better than emitting a document a validator rejects without a reason.
       */
      context.diagnostics.warn(
        "body",
        `${controllerName}.${methodKey}: @Body() on a ${httpMethod.toUpperCase()} route is not documented, ` +
        `use ${BODY_METHODS.map(item => item.toUpperCase()).join(", ")} for a request body`
      );
      return undefined;
    }
    const schema = declaredBodySchema(declared, definition, context);
    if (!hasContent(schema)) {
      return undefined;
    }
    return {
      required: declared.required,
      content: {[contentTypeOf(schema)]: {schema}}
    };
  }
  const inferred = inferBodyType(definition, context);
  if (!inferred) {
    return undefined;
  }
  const inferredSchema = resolveSchema(inferred, context.registry);
  return {required: true, content: {[contentTypeOf(inferredSchema)]: {schema: inferredSchema}}};
}

/**
 * @since 9.6.0
 * @interface
 * @name DeclaredBody
 *
 * @description
 * What a `@Body()` parameter says about the request body.
 */
interface DeclaredBody {
  /** the parameter itself, so a diagnostic can name it */
  record: IMetadata;
  /** `@Body({type})`, when given; a class or a one-element array for a list */
  type?: any;
  /** the declared type from `design:paramtypes` */
  declaredType?: any;
  /** false when the handler accepts an absent payload */
  required: boolean;
  /** the parameter takes the bytes untouched */
  raw: boolean;
  /** a Standard Schema declared by `@BodySchema()` or `@Body({schema})` */
  schema?: any;
}

/**
 * @since 9.6.0
 * @function
 * @name declaredBodyOf
 *
 * @description
 * The `@Body()` parameter of a route, if it declares one.
 *
 * `@Body()` is the strongest possible signal — it names the parameter that carries the payload, and
 * the type it was given. Without recognising it the parameter would count as decorated, be excluded
 * from inference, and the request body would vanish from the document.
 *
 * @param definition the route
 */
function declaredBodyOf(definition: RouteLike): DeclaredBody | undefined {
  const record = definition.allControllerMetadata.find(item =>
    item.propertyKey === definition.method.propertyKey && item.type === "parameter" && item.decorator === Body
  );
  if (record === undefined) {
    return undefined;
  }
  const options = isObject(record.args?.options) ? record.args.options : {};
  const propertyKey = definition.method.propertyKey as string | symbol;
  const declaredTypes = getDesignParamTypes(definition.allControllerMetadata, propertyKey);
  return {
    record,
    type: options.type,
    declaredType: declaredTypes[record.paramIndex as number],
    /** OpenAPI treats a body as required unless told otherwise, and so does `@ApiBody` */
    required: options.required !== false,
    raw: options.raw === true,
    schema: options.schema
  };
}

/**
 * @since 9.6.0
 * @function
 * @name declaredBodySchema
 *
 * @description
 * The schema of a `@Body()` parameter.
 *
 * `type` wins over the declared type, because an interface or a union erases to `Object` at runtime.
 * A one-element array is how OpenAPI lists are spelled — `@Body({type: [LineDto]})` — which is also
 * what `@ApiBody` accepts.
 *
 * @param declared what the parameter says
 * @param definition the route, for a diagnostic
 * @param context registry and diagnostics
 */
function declaredBodySchema(
  declared: DeclaredBody,
  definition: RouteLike,
  context: OperationContext
): SchemaObject {
  const where = `${getProviderClass(definition.controller.provider)?.name ?? "Controller"}.` +
    `${String(definition.method.propertyKey)}`;
  if (declared.raw) {
    /** the handler takes bytes, so the document says octet-stream rather than a JSON object */
    return {type: "string", format: "binary"};
  }
  if (declared.schema !== undefined) {
    const converted = schemaToJsonSchema(declared.schema);
    if (converted !== undefined) {
      return converted;
    }
    context.diagnostics.warn(
      "body",
      `${where}: @BodySchema() schema could not be converted to JSON Schema, falling back to the declared type`
    );
  }
  const type = declared.type ?? declared.declaredType;
  if (type === undefined) {
    context.diagnostics.warn("body", `${where}: @Body() names no type, annotate it with @Body({type})`);
    return {};
  }
  const schema = resolveSchema(resolveTypeArg(type), context.registry);
  if (!hasContent(schema)) {
    /**
     * The generic `resolveSchema` warning does not say which route asked, and a `@Body()` that
     * documents nothing is the failure a reader would notice last — the UI simply renders no form.
     */
    const name = isFunction(type) ? type.name : String(type);
    context.diagnostics.warn(
      "body",
      `${where}: @Body() type ${name} produced no schema, ` +
      "decorate its properties with @ApiProperty or name a type with @Body({type})"
    );
  }
  return schema;
}

/**
 * Infer a request body only when it is unambiguous.
 *
 * Parameter names are not available at runtime, so query parameters can only be
 * documented through @ApiQuery. A body needs no name, but the type has to be a
 * single non injected class argument of POST/PUT/PATCH.
 */
function inferBodyType(definition: RouteLike, context: OperationContext): Function | undefined {
  const controllerName = getProviderClass(definition.controller.provider)?.name ?? "Controller";
  const propertyKey = definition.method.propertyKey as string | symbol;
  const methodKey = String(propertyKey);
  const httpMethod = (definition.method.decorator?.name ?? "").toLowerCase();
  if (BODY_METHODS.indexOf(httpMethod) === -1) {
    return undefined;
  }
  const records = definition.allControllerMetadata.filter(item => item.propertyKey === propertyKey);
  const types = getDesignParamTypes(definition.allControllerMetadata, propertyKey);
  const decoratedIndices = new Set(
    records.filter(item => item.type === "parameter").map(item => item.paramIndex)
  );
  const candidates = types.filter((type, index) =>
    !decoratedIndices.has(index) &&
    isFunction(type) &&
    !IGNORED_PARAM_TYPE_NAMES.has(type.name)
  );
  if (candidates.length > 1) {
    context.diagnostics.warn(
      "body",
      `${controllerName}.${methodKey}: multiple body candidates ` +
      `(${candidates.map(item => item.name).join(", ")}), annotate one with @ApiBody({type})`
    );
    return undefined;
  }
  return candidates[0];
}

function buildResponses(
  definition: RouteLike,
  methodRecords: Array<IMetadata>,
  context: OperationContext,
  descriptorProduces?: string
): Record<string, ResponseObject> {
  const records = findAllDecorators(methodRecords, ApiResponse);
  const contentType = resolveContentType(methodRecords, descriptorProduces);
  const propertyKey = definition.method.propertyKey as string | symbol;
  const returnType = getDesignReturnType(definition.allControllerMetadata, propertyKey);
  const responses: Record<string, ResponseObject> = {};
  if (records.length === 0) {
    const declaredResponse = definition.allControllerMetadata.find(item =>
      item.decorator === ResponseSchema && item.propertyKey === propertyKey
    );
    const declaredSchema = declaredResponse !== undefined ?
      schemaToJsonSchema(declaredResponse.args?.schema) :
      undefined;
    const schema = declaredSchema !== undefined ? declaredSchema : responseSchema(returnType, context);
    const response: ResponseObject = {description: defaultDescription("200")};
    if (hasContent(schema)) {
      response.content = {[contentType]: {schema}};
    } else if (isString(descriptorProduces)) {
      response.content = {[descriptorProduces]: {schema: {}}};
    }
    responses["200"] = response;
    return responses;
  }
  for (const record of records) {
    const options = record.args as ApiResponseOptions;
    const status = String(isNumber(options.status) ? options.status : 200);
    const response: ResponseObject = {
      description: isString(options.description) ? options.description : defaultDescription(status)
    };
    if (isObject(options.headers)) {
      response.headers = options.headers;
    }
    let schema: SchemaObject;
    if (isObject(options.schema) && !isArray(options.schema)) {
      schema = options.schema;
    } else if (isDefined(options.type)) {
      schema = resolveSchema(resolveTypeArg(options.type), context.registry);
    } else if (Number(status) >= 400) {
      schema = errorReference(context);
    } else {
      schema = responseSchema(returnType, context);
    }
    if (options.isArray === true && schema.type !== "array") {
      schema = {type: "array", items: schema};
    }
    if (hasContent(schema)) {
      const media: Record<string, any> = {schema};
      if (options.example !== undefined) {
        media.example = options.example;
      }
      const mediaType = isString(options.contentType) ? options.contentType : contentType;
      response.content = {[mediaType]: media};
    }
    responses[status] = response;
  }
  return responses;
}

function responseSchema(type: any, context: OperationContext): SchemaObject {
  if (type === undefined || type === Object) {
    return {};
  }
  /**
   * Return type of an async handler is Promise, the resolved type is erased.
   * Document it with @ApiResponse({type}) instead of warning on every route.
   */
  if (isFunction(type) && type.name === "Promise") {
    return {};
  }
  return resolveSchema(type, context.registry);
}

function resolveContentType(methodRecords: Array<IMetadata>, descriptorProduces?: string): string {
  const apiProduces = findDecorator(methodRecords, ApiProduces)?.args?.value;
  if (isString(apiProduces)) {
    return apiProduces;
  }
  const produces = findDecorator(methodRecords, Produces)?.args;
  const value = produces?.value ?? produces?.args?.value;
  if (isString(value)) {
    return value;
  }
  if (isString(descriptorProduces)) {
    return descriptorProduces;
  }
  return "application/json";
}

function errorReference(context: OperationContext): SchemaObject {
  if (!context.registry.has("ErrorResponse")) {
    context.registry.addComponent("ErrorResponse", ERROR_RESPONSE_SCHEMA);
  }
  return {$ref: "#/components/schemas/ErrorResponse"};
}

export {ERROR_RESPONSE_SCHEMA};
