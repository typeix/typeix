import {Identity} from "../identity/model";
import {parseExpression} from "../expression/parser";
import {evaluateExpression} from "../expression/evaluate";
import {matchesRoute, RouteMatcher, RouteRuleConfig, routeMatcher} from "./matcher";

/**
 * @since 9.1.0
 * @interface
 * @name GuardRequest
 *
 * @description
 * What a rule may read about the request.
 *
 * Mirrors the shape `Router` hands to a handler, so `path`, `method`, `params`, `headers` and
 * `query` are all available to a rule.
 */
export interface GuardRequest {
  /** request pathname, never including the query string */
  path: string;
  /** http method, upper case */
  method: string;
  /** route parameters captured by the router */
  params?: Record<string, any>;
  /** request headers, matched case insensitively */
  headers?: Record<string, any>;
  /** `URLSearchParams` from the request url, or a plain record */
  query?: any;
}

/**
 * @since 9.1.0
 * @class
 * @name GuardBuilder
 * @constructor
 *
 * @description
 * Declarative rule list: first match wins, and anything unmatched is denied.
 *
 * The default deny is the important part. An endpoint added later without a rule is protected,
 * instead of being reachable because nobody remembered to add one.
 *
 * Each expression is parsed **here**, once, and the AST lives on the rule, so a request only walks
 * the tree and never parses.
 */
export class GuardBuilder {
  private readonly rules: Array<RouteRuleConfig> = [];
  private fallback: RouteRuleConfig | undefined;
  private closedAnyRequest = false;

  /**
   * Add a rule for one or more patterns
   * @param patterns
   * @param rule expression, parsed once here
   * @param methods optional http method restriction
   */
  match(patterns: Array<string> | string, rule: string, methods?: Array<string>): this {
    if (this.closedAnyRequest) {
      throw new Error(
        "a rule was declared after anyRequest(), it could never match; order rules from specific to general"
      );
    }
    const matcher: RouteMatcher = routeMatcher(patterns, methods);
    this.rules.push({matcher, expression: parseExpression(rule), source: rule});
    return this;
  }

  /**
   * Fallback applied when nothing above matched. Without a call to this, unmatched is denied.
   * @param rule
   */
  anyRequest(rule: string): this {
    if (this.fallback !== undefined) {
      throw new Error("anyRequest() was called twice");
    }
    this.fallback = {
      matcher: routeMatcher("/**"),
      expression: parseExpression(rule),
      source: rule
    };
    this.closedAnyRequest = true;
    return this;
  }

  /**
   * Rules in declaration order, plus the fallback when one was declared
   */
  getRules(): Array<RouteRuleConfig> {
    return this.fallback === undefined ? this.rules.slice() : [...this.rules, this.fallback];
  }

  /**
   * Is a fallback declared
   */
  hasFallback(): boolean {
    return this.fallback !== undefined;
  }

  /**
   * Find the first rule that applies to a request
   * @param path
   * @param method
   */
  ruleFor(path: string, method: string): RouteRuleConfig | undefined {
    for (const rule of this.rules) {
      if (matchesRoute(rule.matcher, path, method)) {
        return rule;
      }
    }
    return this.fallback;
  }

  /**
   * Decide a request
   * @param request path, method and the parts a rule can read
   * @param identity
   */
  allows(request: GuardRequest, identity: Identity): {allowed: boolean; rule?: string} {
    const rule = this.ruleFor(request.path, request.method);
    if (rule === undefined) {
      return {allowed: false};
    }
    return {
      allowed: evaluateExpression(rule.expression, {
        identity,
        params: request.params,
        headers: request.headers,
        query: request.query,
        path: request.path,
        method: request.method
      }),
      rule: rule.source
    };
  }
}

/**
 * @since 9.1.0
 * Convenience factory
 * @param configure
 */
export function buildGuards(configure: (guards: GuardBuilder) => void): GuardBuilder {
  const builder = new GuardBuilder();
  configure(builder);
  return builder;
}
