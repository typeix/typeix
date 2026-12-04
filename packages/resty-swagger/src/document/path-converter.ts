import {isString} from "@typeix/utils";

/**
 * RouteParser pattern from @typeix/router, mirrored so path conversion cannot drift
 */
const PATTERN_MATCH = /<((\w+):)?([^>]+)>/g;
const VALID_PARAM_NAME = /^[A-Za-z0-9_.-]+$/;
const REGEX_META = /[\\^$+?()[\]|]/;

export interface ConvertedParameter {
  name: string;
  /** inline route pattern like (\d+) without anchors */
  pattern?: string;
}

export interface ConvertedPath {
  path: string;
  params: Array<ConvertedParameter>;
  expressible: boolean;
  reason?: string;
}

/**
 * Strip regex anchors and the wrapping capture group from an inline route pattern
 * @param pattern `(\d+)` or `[^/]+`
 */
export function stripPattern(pattern: string): string {
  let value = pattern.trim();
  if (value.startsWith("^")) {
    value = value.slice(1);
  }
  if (value.endsWith("$")) {
    value = value.slice(0, -1);
  }
  if (value.startsWith("(") && value.endsWith(")")) {
    value = value.slice(1, -1);
  }
  return value;
}

/**
 * Normalize a version prefix: leading slash, no trailing slash
 * @param prefix `/v1/` -> `/v1`
 */
export function normalizePathPrefix(prefix: string): string {
  if (!isString(prefix) || prefix.length === 0) {
    return "/";
  }
  const withLeading = prefix.charAt(0) === "/" ? prefix : `/${prefix}`;
  return withLeading.length > 1 && withLeading.endsWith("/") ? withLeading.slice(0, -1) : withLeading;
}

/**
 * Check if a route belongs to one of the prefixes.
 *
 * Matching is on whole path segments, so `/v1` matches `/v1/users` but not `/v10/users`.
 *
 * @param path
 * @param prefix single prefix or list of prefixes, undefined matches everything
 */
export function matchesPathPrefix(path: string, prefix?: string | Array<string>): boolean {
  if (prefix === undefined) {
    return true;
  }
  const prefixes: Array<string> = Array.isArray(prefix) ? prefix : [prefix];
  if (prefixes.length === 0) {
    return true;
  }
  return prefixes.some(item => {
    const normalized = normalizePathPrefix(item);
    return normalized === "/" || path === normalized || path.indexOf(`${normalized}/`) === 0;
  });
}

/**
 * Remove a version prefix from a route path
 * @param path
 * @param prefix
 */
export function stripPathPrefix(path: string, prefix: string): string {
  const normalized = normalizePathPrefix(prefix);
  if (normalized === "/") {
    return path;
  }
  if (path === normalized) {
    return "/";
  }
  if (path.indexOf(`${normalized}/`) === 0) {
    return path.slice(normalized.length);
  }
  return path;
}

/**
 * Convert a typeix route path to an OpenAPI path template.
 *
 * `/<id>`      -> `/{id}`
 * `/<id:(\d+)>` -> `/{id}` with pattern `\d+`
 *
 * Routes that cannot be expressed as an OpenAPI path (regular expressions,
 * wildcards) are reported as not expressible instead of being emitted raw.
 *
 * @param path
 */
export function convertPath(path: string): ConvertedPath {
  if (!isString(path) || path.length === 0) {
    return {path: "", params: [], expressible: false, reason: "empty route path"};
  }
  if (path === "*") {
    return {path, params: [], expressible: false, reason: "wildcard route is not expressible as an OpenAPI path"};
  }
  if (path.charAt(0) !== "/") {
    return {path, params: [], expressible: false, reason: "route must start with / to be an OpenAPI path"};
  }
  const params: Array<ConvertedParameter> = [];
  const converted = path.replace(
    PATTERN_MATCH,
    (match: string, key: string, source: string, pattern: string) => {
      const name = key === undefined ? pattern : key.slice(0, -1);
      const param: ConvertedParameter = {name};
      if (key !== undefined) {
        param.pattern = stripPattern(pattern);
      }
      params.push(param);
      return `{${name}}`;
    }
  );
  for (const param of params) {
    if (!VALID_PARAM_NAME.test(param.name)) {
      return {
        path: converted,
        params,
        expressible: false,
        reason: `parameter ${param.name} has an invalid OpenAPI name`
      };
    }
  }
  if (converted.includes("<") || converted.includes(">")) {
    return {path: converted, params, expressible: false, reason: "malformed route parameter"};
  }
  if (converted.indexOf("*") !== -1) {
    return {path: converted, params, expressible: false, reason: "wildcard segment is not expressible as an OpenAPI path"};
  }
  if (REGEX_META.test(converted)) {
    return {
      path: converted,
      params,
      expressible: false,
      reason: "regular expression route is not expressible as an OpenAPI path"
    };
  }
  return {path: converted, params, expressible: true};
}
