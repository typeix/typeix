import {Injector} from "@typeix/di";
import {IResolvedRoute, RouterError} from "@typeix/router";
import {QueryOptions} from "../decorators/query-param";
import {validateStandardSchema} from "../schema";
import {RestyResponse} from "../interfaces";

/**
 * One `@Query()` parameter of a route, as the route handler resolved it.
 * @since 9.8.0
 */
export interface QueryParam {
  token: string;
  type?: Function;
  options?: QueryOptions;
}

/**
 * Turn `URLSearchParams` into a plain object.
 *
 * A key written once is a string; a key repeated becomes an array, which is what a schema expecting
 * a list needs and what a hand written handler normally wants.
 *
 * @param searchParams the parsed query
 */
export function queryObjectOf(searchParams: any): Record<string, any> {
  const result: Record<string, any> = {};
  if (searchParams === undefined || searchParams === null || typeof searchParams.forEach !== "function") {
    return result;
  }
  searchParams.forEach((rawValue: string, key: string) => {
    if (Object.prototype.hasOwnProperty.call(result, key)) {
      const existing = result[key];
      result[key] = Array.isArray(existing) ? [...existing, rawValue] : [existing, rawValue];
    } else {
      result[key] = rawValue;
    }
  });
  return result;
}

/**
 * Coerce a primitive query value to the declared parameter type.
 * @param value the query object
 * @param type declared parameter type
 */
function coerceQuery(value: Record<string, any>, type?: Function): any {
  if (type === Number) {
    const result: Record<string, any> = {};
    for (const key of Object.keys(value)) {
      const raw = value[key];
      const next = Array.isArray(raw) ? raw.map(Number) : Number(raw);
      result[key] = Array.isArray(next) ? next.filter(item => !Number.isNaN(item)) : (Number.isNaN(next) ? raw : next);
    }
    return result;
  }
  if (type === Boolean) {
    const truthy = (raw: any): any => raw === "true" || raw === "1" ? true : raw === "false" || raw === "0" ? false : raw;
    const result: Record<string, any> = {};
    for (const key of Object.keys(value)) {
      const raw = value[key];
      result[key] = Array.isArray(raw) ? raw.map(truthy) : truthy(raw);
    }
    return result;
  }
  return value;
}

/**
 * Publish every `@Query()` parameter of a route on the request injector.
 *
 * Runs in the pre-handler phase after the body, so a gating interceptor that refuses a request
 * never reaches it. A validation failure writes the status and returns the refusal body, matching
 * the body decoder so `@OnError()` does not overwrite a 400 with a 404.
 *
 * @param injector request injector
 * @param route resolved route, carrying the parsed URL
 * @param response node response
 * @param params the route's query parameters
 * @since 9.8.0
 */
export async function resolveQueryParams(
  injector: Injector,
  route: IResolvedRoute,
  response: RestyResponse,
  params: Array<QueryParam>
): Promise<any> {
  if (params.length === 0) {
    return undefined;
  }
  const raw = queryObjectOf(route?.url?.searchParams);
  try {
    for (const param of params) {
      const options = param.options ?? {};
      if (options.required === true && Object.keys(raw).length === 0) {
        throw new RouterError("@Query: query parameters are required and none were sent", 400);
      }
      let value: any = options.schema === undefined ? coerceQuery(raw, param.type) : raw;
      if (options.schema !== undefined) {
        value = await validateStandardSchema(options.schema, value, "Query");
      }
      injector.set(param.token, value);
    }
    return undefined;
  } catch (error) {
    const status = error instanceof RouterError ? error.getCode() : 400;
    const message = error instanceof RouterError ? error.getMessage() : (error instanceof Error ? error.message : String(error));
    response.statusCode = status;
    const refusal: any = {message, statusCode: status};
    if (Array.isArray((error as any)?.issues)) {
      refusal.issues = (error as any).issues;
    }
    return refusal;
  }
}
