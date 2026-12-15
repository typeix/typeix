import {
  DocumentNode,
  ExecutionResult,
  GraphQLSchema,
  NoSchemaIntrospectionCustomRule,
  execute,
  getOperationAST,
  parse,
  specifiedRules,
  validate
} from "graphql";
import {
  getRequestBody,
  getRequest,
  getResponse,
  getTelemetry,
  IRouteHandler,
  IResolvedRoute,
  runInTelemetrySpan
} from "@typeix/resty";
import {isArray, isObject, isString} from "@typeix/utils";
import {renderPlayground} from "../ui/playground";
import {RequestScope, REQUEST_SCOPE} from "../resolvers/request-scope";
import {ErrorFormatOptions, errorOptionsOf, formatError, formatErrors} from "./errors";
import {checkQueryLimits, QueryLimits} from "./limits";

export type {ErrorFormatOptions} from "./errors";
export {formatError} from "./errors";
export type {QueryLimits, QueryShape} from "./limits";
export {checkQueryLimits, measureQueryShape} from "./limits";

/**
 * @since 9.0.0
 * @interface
 * @name GraphQLHandlerConfig
 *
 * @description
 * Http handler options
 */
export interface GraphQLHandlerConfig extends QueryLimits, ErrorFormatOptions {
  schema: GraphQLSchema;
  /**
   * Module injector of the application.
   *
   * When present, every request gets its own child injectors so request scoped
   * resolvers are created and destroyed like resty controllers.
   */
  moduleInjector?: any;
  /** allow introspection queries, defaults to true */
  introspection?: boolean;
  /** maximum number of operations in one batch, 0 disables batching */
  maxBatchSize?: number;
  /** build the per request context, `injector` and `request` are added */
  contextFactory?: (injector: any) => any;
  /** serve the built in playground on GET with an html accept header */
  ui?: boolean;
  title?: string;
}

interface OperationResult {
  status: number;
  body: any;
}

const JSON_TYPE = "application/json; charset=utf-8";
const HTML_TYPE = "text/html; charset=utf-8";

function acceptsHtml(headers: any): boolean {
  const accept = headers?.accept;
  return isString(accept) && accept.indexOf("text/html") !== -1;
}

function badRequest(message: string): OperationResult {
  return {status: 400, body: {errors: [{message}]}};
}

function fromSearchParams(params: URLSearchParams): any {
  return {
    query: params.get("query"),
    variables: params.get("variables"),
    operationName: params.get("operationName")
  };
}

/**
 * Parse the request payload, returns an error string on malformed input
 * @param request
 * @param route
 */
async function readPayload(request: any, route: IResolvedRoute): Promise<{payload?: any; error?: string}> {
  if (request.method === "GET") {
    return {payload: fromSearchParams(route.url?.searchParams as URLSearchParams)};
  }
  let raw: Buffer;
  try {
    raw = await getRequestBody(request);
  } catch {
    return {error: "Request body could not be read"};
  }
  const text = raw.toString("utf8").trim();
  if (text.length === 0) {
    return {error: "Request body is empty"};
  }
  try {
    return {payload: JSON.parse(text)};
  } catch {
    return {error: "Request body must be valid JSON"};
  }
}

/**
 * Execute one graphql operation.
 *
 * Parse and validation failures answer 400 with no data, execution failures answer
 * 200 with `errors`, as required by the GraphQL-over-HTTP specification.
 *
 * @param schema
 * @param payload
 * @param contextValue
 * @param config
 */
export async function runOperation(
  schema: GraphQLSchema,
  payload: any,
  contextValue: any,
  config: GraphQLHandlerConfig,
  method = "POST"
): Promise<OperationResult> {
  if (!isObject(payload) || !isString(payload.query)) {
    return badRequest("Must provide a query string.");
  }
  const errorOptions: ErrorFormatOptions = errorOptionsOf(config);
  let document: DocumentNode;
  try {
    document = parse(payload.query);
  } catch (e) {
    return {status: 400, body: {errors: [formatError(e, errorOptions)]}};
  }
  let variables = payload.variables;
  if (isString(variables) && variables.length > 0) {
    try {
      variables = JSON.parse(variables);
    } catch {
      return badRequest("Variables must be a valid JSON object.");
    }
  }
  /**
   * Limits are structural, they are checked before validation because a huge document is
   * the cheap half of the attack and validation walks the whole thing
   */
  const limits = checkQueryLimits(document, config);
  if (!limits.ok) {
    return {status: 400, body: {errors: [{message: limits.message}]}};
  }
  const rules = config.introspection === false ?
    [...specifiedRules, NoSchemaIntrospectionCustomRule] :
    specifiedRules;
  const validationErrors = validate(schema, document, rules);
  if (validationErrors.length > 0) {
    return {
      status: 400,
      body: {errors: validationErrors.map(error => formatError(error, errorOptions))}
    };
  }
  /**
   * graphql core executes a mutation regardless of the transport, so the restriction has
   * to be enforced here: a GET must never cause a side effect
   */
  if (method === "GET") {
    const operation = getOperationAST(document, isString(payload.operationName) ? payload.operationName : undefined);
    if (operation && operation.operation !== "query") {
      return {
        status: 405,
        body: {errors: [{message: `Method Not Allowed: ${operation.operation} over GET`}]}
      };
    }
  }
  const operationAst = getOperationAST(document, isString(payload.operationName) ? payload.operationName : undefined);
  const operationName = isString(payload.operationName) ?
    payload.operationName :
    (operationAst?.name?.value ?? "anonymous");
  const result: ExecutionResult = await runInTelemetrySpan(
    getTelemetry(contextValue?.injector),
    `graphql.operation ${operationName}`,
    {
      kind: "internal",
      attributes: {
        "graphql.operation.type": operationAst?.operation,
        "graphql.operation.name": operationName
      }
    },
    async () => await execute({
      schema,
      document,
      contextValue,
      variableValues: isObject(variables) ? variables : undefined,
      operationName: isString(payload.operationName) ? payload.operationName : undefined
    })
  );
  return {status: 200, body: toResponseBody(result, errorOptions)};
}

/**
 * Convert an execution result into a plain response body.
 *
 * The result cannot be returned as is once masking is possible: `GraphQLError` serializes
 * itself and the router would stringify the unmasked message.
 *
 * @param result
 * @param options
 */
export function toResponseBody(result: ExecutionResult, options: ErrorFormatOptions = {}): any {
  const body: Record<string, any> = {data: result.data ?? null};
  if (isArray(result.errors) && result.errors.length > 0) {
    body.errors = formatErrors(result.errors, options);
  }
  if (isObject(result.extensions)) {
    body.extensions = result.extensions;
  }
  return body;
}

/**
 * @since 9.0.0
 * @function
 * @name createGraphQLHandler
 *
 * @param {GraphQLHandlerConfig} config
 * @returns {IRouteHandler}
 *
 * @description
 * Resty route handler serving graphql over http.
 *
 * Every error is caught here: an exception escaping into `Router#requestHandler`
 * would be rewritten into the router error payload and break spec compliance.
 */
export function createGraphQLHandler(config: GraphQLHandlerConfig): IRouteHandler {
  return async (injector: any, route: IResolvedRoute) => {
    const request = getRequest(injector);
    const response = getResponse(injector);
    response.setHeader("Content-Type", JSON_TYPE);
    if (request.method === "GET" && config.ui !== false && acceptsHtml(route.headers)) {
      response.setHeader("Content-Type", HTML_TYPE);
      return renderPlayground({
        endpoint: route.url?.pathname ?? "/graphql",
        title: config.title ?? "GraphQL"
      });
    }
    const {payload, error} = await readPayload(request, route);
    if (error) {
      response.statusCode = 400;
      return {errors: [{message: error}]};
    }
    const contextValue = buildContext(injector, request, response, config);
    const scope = createScope(config, request, response, injector);
    if (scope) {
      Object.defineProperty(contextValue, REQUEST_SCOPE, {value: scope, enumerable: false});
    }
    try {
      if (isArray(payload)) {
        const max = config.maxBatchSize ?? 0;
        if (max <= 0) {
          response.statusCode = 400;
          return {errors: [{message: "Batching is disabled"}]};
        }
        if (payload.length > max) {
          response.statusCode = 400;
          return {errors: [{message: `Batch size exceeds ${max}`}]};
        }
        const results = await Promise.all(
          payload.map(item => runOperation(config.schema, item, contextValue, config, request.method))
        );
        const status = results.every(item => item.status >= 400) ? results[0].status : 200;
        response.statusCode = status;
        return results.map(item => item.body);
      }
      const result = await runOperation(config.schema, payload, contextValue, config, request.method);
      response.statusCode = result.status;
      return result.body;
    } catch {
      response.statusCode = 500;
      return {errors: [{message: "Internal server error"}]};
    }
  };
}

/**
 * Create the per request scope and destroy it once the response is over.
 *
 * `finish` is the normal path, `close` covers a client abort; the scope guards against
 * double destroy.
 * @param config
 * @param request
 * @param response
 * @param requestInjector the HTTP request injector holding request-scoped bindings
 */
function createScope(
  config: GraphQLHandlerConfig,
  request: any,
  response: any,
  requestInjector?: any
): RequestScope | undefined {
  if (!config.moduleInjector) {
    return undefined;
  }
  const scope = new RequestScope(config.moduleInjector, request, response, requestInjector);
  const destroy = () => scope.destroy();
  response.once("finish", destroy);
  response.once("close", destroy);
  return scope;
}

function buildContext(injector: any, request: any, response: any, config: GraphQLHandlerConfig): any {
  const provided = config.contextFactory ? config.contextFactory(injector) : undefined;
  const contextValue = isObject(provided) ? provided : {};
  if (contextValue.injector === undefined) {
    contextValue.injector = injector;
  }
  if (contextValue.request === undefined) {
    contextValue.request = request;
  }
  if (contextValue.response === undefined) {
    contextValue.response = response;
  }
  return contextValue;
}
