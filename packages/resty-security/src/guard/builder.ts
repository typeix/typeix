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
interface CachedGuardDecision {
  revision: number;
  rule: RouteRuleConfig | undefined;
}

const ROUTE_CACHE_LIMIT = 256;

export class GuardBuilder {
  private readonly rules: Array<RouteRuleConfig> = [];
  private fallback: RouteRuleConfig | undefined;
  private closedAnyRequest = false;
  private revision = 0;
  /**
   * Selected guard per route rule. The route rule instance is stable for the router lifetime,
   * while the resolved route object is rebuilt per request. Entries are keyed further by
   * method and concrete pathname so a parameterized route with an inline-constraint or literal
   * guard rule keeps exact first-match-wins semantics.
   */
  private readonly routeCache = new WeakMap<object, Map<string, CachedGuardDecision>>();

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
    this.revision += 1;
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
    this.revision += 1;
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
   * Decide a request by selecting the first matching rule and evaluating it
   * @param request path, method and the parts a rule can read
   * @param identity
   */
  allows(request: GuardRequest, identity: Identity): {allowed: boolean; rule?: string} {
    const rule = this.ruleFor(request.path, request.method);
    return this.decide(rule, request, identity);
  }

  /**
   * Decide a request using a router-matched route rule as the cache key.
   *
   * The route rule is stable across requests, so after the first request for a given path and
   * method the rule list is not scanned again: the already-selected rule is evaluated directly.
   * A missing route key (custom `IRoute` without a resolved route, test doubles) falls back to the
   * linear `allows()` path.
   *
   * @param routeKey the registered rule instance from `IResolvedRoute.rule`
   * @param request path, method and the parts a rule can read
   * @param identity
   */
  allowsForRoute(
    routeKey: object | undefined,
    request: GuardRequest,
    identity: Identity
  ): {allowed: boolean; rule?: string} {
    const rule = this.cachedRuleFor(routeKey, request);
    return this.decide(rule, request, identity);
  }

  private decide(
    rule: RouteRuleConfig | undefined,
    request: GuardRequest,
    identity: Identity
  ): {allowed: boolean; rule?: string} {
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

  private cachedRuleFor(routeKey: object | undefined, request: GuardRequest): RouteRuleConfig | undefined {
    if (routeKey === undefined || routeKey === null || typeof routeKey !== "object") {
      return this.ruleFor(request.path, request.method);
    }
    let entries = this.routeCache.get(routeKey);
    if (entries === undefined) {
      entries = new Map();
      this.routeCache.set(routeKey, entries);
    }
    const key = `${request.method.toUpperCase()}\u0000${request.path}`;
    const cached = entries.get(key);
    if (cached !== undefined && cached.revision === this.revision) {
      return cached.rule;
    }
    const rule = this.ruleFor(request.path, request.method);
    if (cached !== undefined || entries.size < ROUTE_CACHE_LIMIT) {
      entries.set(key, {revision: this.revision, rule});
    }
    return rule;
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
