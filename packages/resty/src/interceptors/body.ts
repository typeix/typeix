import {Injector} from "@typeix/di";
import {RouterError} from "@typeix/router";
import {BodyOptions} from "../decorators/body-param";
import {validateStandardSchema} from "../schema";
import {RestyRequest, RestyResponse} from "../interfaces";
import {getRequestBody} from "../helpers/server";

/**
 * Content types recognised as JSON when no explicit list is given.
 */
const JSON_TYPES = ["application/json"];

/**
 * @since 9.6.0
 * @interface
 * @name BodyParam
 *
 * @description
 * One `@Body()` parameter of a route, as the route handler resolved it.
 */
export interface BodyParam {
  /** the injector key this parameter resolves from */
  token: string;
  /** the declared type, from `design:paramtypes` */
  type?: Function;
  /** what the decorator was given */
  options?: BodyOptions;
}

/**
 * @since 9.6.0
 * @function
 * @name resolveBodyParams
 *
 * @description
 * Read the request body once and publish every `@Body()` parameter of the route.
 *
 * Called from the executor immediately before the handler, which is what makes the ordering right:
 * a global, controller or method interceptor that refuses a request returns without calling the
 * handler, so the payload is never buffered or parsed.
 *
 * It is a step rather than an interceptor because `InterceptedRequest.handler` is the final handler
 * call, not the next step — an interceptor that calls it skips every interceptor registered after it,
 * so a body read implemented as one could be lost silently.
 *
 * Every rejection writes its status on the response and returns the refusal body instead of throwing.
 * A throw would leave the chain, the router would re-dispatch to the `ERROR` route, and with no error
 * route registered that pass overwrites the status with 404 — a malformed payload would read as
 * "not found".
 *
 * @param injector the request injector the tokens are published on
 * @param request the incoming request
 * @param response the response a refusal is written to
 * @param params the route's `@Body()` parameters
 * @returns a refusal body when a parameter could not be decoded, `undefined` otherwise
 */
export async function resolveBodyParams(
  injector: Injector,
  request: RestyRequest,
  response: RestyResponse,
  params: Array<BodyParam>
): Promise<any> {
  if (params.length === 0) {
    return undefined;
  }
  const raw = await getRequestBody(request);
  const contentType = contentTypeOf(request);
  try {
    for (const param of params) {
      const options = param.options ?? {};
      let value = decodeParam(raw, options, contentType, param.type);
      if (options.schema !== undefined) {
        value = await validateStandardSchema(options.schema, value, "Body");
      }
      injector.set(param.token, value);
    }
    return undefined;
  } catch (error) {
    const status = error instanceof RouterError ? error.getCode() : 400;
    const message = error instanceof RouterError ? error.getMessage() : messageOf(error);
    response.statusCode = status;
    const refusal: any = {message, statusCode: status};
    if (Array.isArray((error as any)?.issues)) {
      refusal.issues = (error as any).issues;
    }
    return refusal;
  }
}

/**
 * The content type of a request, without its parameters.
 * @param request the incoming request
 */
export function contentTypeOf(request: RestyRequest): string {
  const header = request.headers?.["content-type"];
  const value = Array.isArray(header) ? header[0] : header;
  return typeof value === "string" ? value.split(";")[0].trim().toLowerCase() : "";
}

/**
 * Whether a content type is JSON.
 * @param contentType the normalised header value
 */
export function isJsonContentType(contentType: string): boolean {
  return JSON_TYPES.indexOf(contentType) !== -1 || contentType.endsWith("+json");
}

/**
 * @since 9.6.0
 * @function
 * @name decodeParam
 *
 * @description
 * Decode one `@Body()` parameter.
 *
 * @param raw the body bytes
 * @param options the parameter's options, declaring its type
 * @param contentType the request's content type
 * @param declaredType the type from `design:paramtypes`, used when the options name none
 */
export function decodeParam(
  raw: Buffer,
  options: BodyOptions = {},
  contentType: string,
  declaredType?: Function
): any {
  const type = options.type ?? declaredType;
  /**
   * An explicit `contentType` list is strict: anything else is a 415, so a client sending the wrong
   * type is told so instead of receiving an unexplainable parse error.
   *
   * Without it the decorator is permissive on purpose. An absent `Content-Type` is what `curl -d` and
   * most test clients send, and a `text/plain` body is a legitimate string — rejecting either would
   * make the decorator feel broken for the most common first experiment.
   */
  if (options.contentType !== undefined && contentType !== "" && options.contentType.indexOf(contentType) === -1) {
    throw new RouterError(`@Body: unsupported content type "${contentType}"`, 415);
  }
  if (options.limit !== undefined && raw.length > options.limit) {
    throw new RouterError(`@Body: payload of ${raw.length} bytes exceeds the limit of ${options.limit}`, 400);
  }
  if (raw.length === 0) {
    if (options.required === true) {
      throw new RouterError("@Body: a body is required and none was sent", 400);
    }
    return undefined;
  }
  if (options.raw === true) {
    return deliver(raw, options);
  }
  if (options.transform !== undefined) {
    return deliver(transform(raw, options, contentType), options);
  }
  const parsed = parse(raw, contentType);
  return deliver(instantiate(parsed, type), options);
}

/**
 * Parse the bytes.
 * @param raw the body
 * @param contentType the request's content type
 */
function parse(raw: Buffer, contentType: string): any {
  if (contentType !== "" && !isJsonContentType(contentType)) {
    /** a `text/plain` body is a string, not a failed JSON document */
    return raw.toString("utf8");
  }
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch (error) {
    throw new RouterError(`@Body: payload is not valid JSON: ${messageOf(error)}`, 400);
  }
}

/**
 * Turn a parsed value into the declared type.
 *
 * Assigning onto a fresh instance rather than returning the plain object is what makes
 * `instanceof` true and keeps a class default the payload omitted. Only the top level is mapped: a
 * recursive mapper needs a schema, which is what `transform` is for.
 *
 * A type given as a one-element array — `@Body({type: [LineDto]})` — means a list of that type, the
 * spelling `@ApiBody({type})` also uses. A list type requires a list payload: silently accepting a
 * single object there would document an array and deliver something else.
 *
 * @param parsed the parsed payload
 * @param type the declared type
 */
function instantiate(parsed: any, type: Function | [Function] | undefined): any {
  if (Array.isArray(type)) {
    const [item] = type;
    if (!Array.isArray(parsed)) {
      throw new RouterError("@Body: a list type was declared but the payload is not an array", 400);
    }
    return parsed.map(entry => instantiate(entry, item));
  }
  if (type === undefined || type === Object || type === Array || parsed === null || typeof parsed !== "object") {
    return parsed;
  }
  if (Array.isArray(parsed)) {
    return parsed.map(item => instantiate(item, type));
  }
  try {
    return Object.assign(new (type as any)(), parsed);
  } catch (error) {
    throw new RouterError(
      `@Body: cannot construct ${type.name} - a body type needs a constructor that can run without ` +
      `arguments: ${messageOf(error)}`,
      400
    );
  }
}

/**
 * Run a caller's transform, turning a throw into a 400.
 * @param raw the body
 * @param options the parameter's options
 * @param contentType the request's content type
 */
function transform(raw: Buffer, options: BodyOptions, contentType: string): any {
  try {
    return (options.transform as any)(raw, contentType);
  } catch (error) {
    throw new RouterError(`@Body: transform failed: ${messageOf(error)}`, 400);
  }
}

/**
 * Run the caller's validation, then hand the value back.
 * @param value the decoded value
 * @param options the parameter's options
 */
function deliver(value: any, options: BodyOptions): any {
  if (options.validate === undefined) {
    return value;
  }
  try {
    options.validate(value);
  } catch (error) {
    throw new RouterError(`@Body: ${messageOf(error)}`, 400);
  }
  return value;
}

/**
 * A message for a thrown value.
 * @param error the failure
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
