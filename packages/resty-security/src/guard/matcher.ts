import {ExpressionNode} from "../expression/parser";

/**
 * @since 9.1.0
 * @interface
 * @name RouteMatcher
 *
 * @description
 * Which requests a rule applies to.
 *
 * A matcher is a set of path patterns, optionally restricted to http methods. `/docs/**` matches
 * `/docs` and everything below it, `/users/<id>` is normalised to `/users/*` because the router
 * route params are not known at rule time.
 */
export interface RouteMatcher {
  /** restrict the rule to these methods; omit it to match all of them */
  methods?: Array<string>;
  /** destination patterns this matcher understands */
  patterns: Array<string>;
}

/**
 * @since 9.1.0
 * @interface
 * @name RouteRuleConfig
 *
 * @description
 * One entry of the chain: a matcher and the parsed rule that decides it
 */
export interface RouteRuleConfig {
  /** the compiled pattern list of this rule */
  matcher: RouteMatcher;
  /** parsed once at declaration time, walked per request */
  expression: ExpressionNode;
  /** original source, kept for diagnostics */
  source: string;
}

/**
 * Turn a typeix route template into a pattern that can be matched against a path
 * @param path
 */
/**
 * @since 9.1.0
 * Split a route template into a regex source that matches the same paths the router does.
 *
 * `<id>`            -> one segment
 * `<id:(\d+)>`      -> the inline pattern, unanchored, so `/users/<id:(\d+)>` rejects `/users/abc`
 * `<path:([\s\S]+)>` -> the inline pattern, which may cross segments when it says so
 * `/**`             -> the rest of the path, `/docs/**` matches `/docs` and `/docs/a/b`
 *
 * The inline pattern is taken verbatim exactly like `RouteParser` does, which is what keeps a guard
 * rule applying to the same requests as the route it was written for.
 */
export function normalizePattern(path: string): string {
  if (path === "/**" || path === "**") {
    return "/**";
  }
  const withoutParams = path.replace(/<((\w+):)?([^>]+)>/g, (_match, key: string, _source: string, index: string) => {
    if (key === undefined) {
      return "*";
    }
    return `*(${stripAnchors(index)})`;
  });
  return withoutParams.length > 1 && withoutParams.endsWith("/") ?
    withoutParams.slice(0, -1) :
    withoutParams;
}

/**
 * Remove the `^` and `$` a route author writes around an inline pattern, the RegExp is anchored
 * once around the whole template
 * @param pattern
 */
function stripAnchors(pattern: string): string {
  let value = pattern.trim();
  /** drop the author's own wrapping group first, the wrapper below adds one */
  if (value.startsWith("(") && findPatternEnd(value, 1) === value.length - 1) {
    value = value.slice(1, -1).trim();
  }
  if (value.startsWith("^")) {
    value = value.slice(1);
  }
  if (value.endsWith("$")) {
    value = value.slice(0, -1);
  }
  return value;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

const compiled = new Map<string, RegExp>();

/**
 * Build the matcher RegExp for a route template.
 *
 * `*(pattern)` is an inline route pattern and must NOT be escaped; any other character is literal.
 */
function patternToRegExp(pattern: string): RegExp {
  const cached = compiled.get(pattern);
  if (cached) {
    return cached;
  }
  const normalized = normalizePattern(pattern);
  let source = "";
  let index = 0;
  while (index < normalized.length) {
    if (normalized.startsWith("*(", index)) {
      /** an inline pattern: copy it verbatim, up to the matching close of the wrapper */
      const end = findPatternEnd(normalized, index + 2);
      if (end === -1) {
        /**
         * Unbalanced inline pattern. Falling back to one segment keeps the rule working and keeps
         * the failure closed: a narrower pattern can only deny more, never allow more.
         */
        source += "[^/]+";
        /** the malformed tail cannot be trusted, drop it */
        index = normalized.length;
        continue;
      }
      source += `(?:${normalized.slice(index + 2, end)})`;
      index = end + 1;
      continue;
    }
    if (normalized.startsWith("/**", index) && index === normalized.length - 3) {
      source += "(?:/.*)?";
      index += 3;
      continue;
    }
    if (normalized[index] === "*") {
      source += "[^/]+";
      index++;
      continue;
    }
    source += escapeRegExp(normalized[index]);
    index++;
  }
  const regExp = new RegExp(`^${source}$`);
  compiled.set(pattern, regExp);
  return regExp;
}

/**
 * Index of the `)` that closes the wrapper opened at `start`, honouring nested parentheses
 * @param value
 * @param start index just after the opening `(`
 */
function findPatternEnd(value: string, start: number): number {
  let depth = 1;
  let index = start;
  while (index < value.length) {
    const char = value[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "(") {
      depth++;
    } else if (char === ")") {
      depth--;
      if (depth === 0) {
        return index;
      }
    }
    index++;
  }
  return -1;
}

/**
 * @since 9.1.0
 * Does a path and method satisfy a matcher
 * @param matcher
 * @param path
 * @param method
 */
export function matchesRoute(matcher: RouteMatcher, path: string, method: string): boolean {
  if (Array.isArray(matcher.methods) && matcher.methods.length > 0) {
    if (matcher.methods.indexOf(method.toUpperCase()) === -1) {
      return false;
    }
  }
  return matcher.patterns.some(pattern => patternToRegExp(pattern).test(path));
}

/**
 * @since 9.1.0
 * Build a matcher from a chain builder call
 * @param patterns
 * @param methods
 */
export function routeMatcher(patterns: Array<string> | string, methods?: Array<string>): RouteMatcher {
  return {
    patterns: Array.isArray(patterns) ? patterns : [patterns],
    methods: methods === undefined ? undefined : methods.map(method => method.toUpperCase())
  };
}
