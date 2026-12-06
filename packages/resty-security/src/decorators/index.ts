import {createMethodInterceptor, Interceptor, Method} from "@typeix/di";
import {createParameterDecorator, IMetadata} from "@typeix/metadata";
import {getRequest, RouterError} from "@typeix/resty";
import {parseExpression, ExpressionNode} from "../expression/parser";
import {evaluateExpression, ExpressionScope} from "../expression/evaluate";
import {IDENTITY, IDENTITY_CONTEXT, IdentityContext} from "../identity/context";
import {Identity, guestIdentity} from "../identity/model";

export {IDENTITY};

/**
 * @since 9.1.0
 * @interface
 * @name RuleConfig
 *
 * @description
 * A rule bound to one handler
 */
export interface RuleConfig {
  /** parsed once at decoration time, evaluated per call */
  expression: ExpressionNode;
  /** true for `@GuardResult`, which runs the rule on the handler's return value */
  isResult?: boolean;
  /** original source, kept for diagnostics */
  source: string;
}

/**
 * @since 9.1.0
 * @class
 * @name GuardMethodInterceptor
 * @constructor
 *
 * @description
 * Runs a `@Guard` or `@GuardResult` rule around a method call.
 *
 * Registered through `createMethodInterceptor`, so `@typeix/di` wraps the handler method of a
 * controller or of a graphql resolver, and the injector constructs this class.
 */
export class GuardMethodInterceptor implements Interceptor {
  /**
   * Evaluate the rule, then call the handler
   *
   * `@GuardResult` runs the handler first, because the rule reads its return value; `@Guard` runs
   * the rule first, so a forbidden call never executes. A denial throws `RouterError(403)`, which
   * `GuardChain` translates into a status.
   *
   * @param method the intercepted method, with `decoratorArgs` carrying the parsed rule
   * @returns the handler result, unchanged when the rule holds
   */
  async invoke(method: Method): Promise<any> {
    const config = (method.decoratorArgs ?? {}) as RuleConfig;
    if (config.expression === undefined) {
      return await method.invoke();
    }
    const identity = this.identityOf(method.injector);
    if (config.isResult === true) {
      /**
       * `invoke()`, never `invokeWithArgs()`: the latter overwrites the handler arguments with the
       * ones passed to it, so calling it without arguments silently drops every `@PathParam`.
       */
      const result = await method.invoke();
      const resultScope = {...this.requestScope(method), identity, result};
      if (!evaluateExpression(config.expression, resultScope)) {
        throw new RouterError(`Forbidden: ${config.source}`, 403);
      }
      return result;
    }
    const scope = {...this.requestScope(method), identity};
    if (!evaluateExpression(config.expression, scope)) {
      throw new RouterError(`Forbidden: ${config.source}`, 403);
    }
    return await method.invoke();
  }

  /**
   * The request as a rule sees it.
   *
   * A method rule runs inside the route pipeline, but `@typeix/di` builds the intercepted method
   * with `injector`, `decoratorArgs` and `methodArgs` only - no route, no request - so the request
   * is read through the injector helper. `route` and `request` are still consulted first: resty
   * passes both on a request interceptor, and reading them keeps this in step with the chain when
   * the shape is available.
   *
   * Route parameters are **not** available here, see {@link assertNoRouteParams}.
   *
   * @param method
   * @private
   */
  private requestScope(method: Method): Omit<ExpressionScope, "identity"> {
    const route: any = (method as any).route;
    const request: any = (method as any).request ?? this.requestOf(method.injector);
    const url: string = request?.url ?? "";
    const [pathname, search] = url.split("?");
    return {
      path: route?.url?.pathname ?? (pathname || route?.path),
      method: request?.method ?? route?.method,
      headers: route?.headers ?? request?.headers,
      query: route?.url?.searchParams ?? new URLSearchParams(search ?? "")
    };
  }

  /**
   * The request, when the injector has one.
   *
   * `getRequest` throws on an injector that was never wired to a server - a unit test building a
   * bare injector, for instance - and a rule that only reads the identity must keep working there.
   *
   * @param injector
   * @private
   */
  private requestOf(injector: Method["injector"]): any {
    try {
      return getRequest(injector);
    } catch {
      return undefined;
    }
  }

  /**
   * Identity from the value token, falling back to the mutable context, then to the guest
   * @param injector
   * @private
   */
  private identityOf(injector: Method["injector"]): Identity {
    if (injector.has(IDENTITY)) {
      return injector.get(IDENTITY) as Identity;
    }
    if (injector.has(IDENTITY_CONTEXT)) {
      return (injector.get(IDENTITY_CONTEXT) as IdentityContext).identity;
    }
    return guestIdentity();
  }
}

/**
 * Reject `#param` in a method rule at declaration time.
 *
 * A route parameter only exists on the resolved route, and a `@typeix/di` method interceptor is
 * built without one, so `#id` could never resolve here. Leaving it in would make the comparison
 * `undefined == …`, which turns into a 403 for every request - a silent denial. Failing at class
 * definition names the problem instead, and `path` covers the cases a method rule can express.
 *
 * @param node parsed rule
 * @param decorator decorator name, for the message
 */
function assertNoRouteParams(node: ExpressionNode, decorator: string): void {
  if (node.kind === "compare") {
    for (const operand of [node.left, node.right]) {
      if (operand.kind === "param") {
        throw new Error(
          `${decorator}: route parameters like "#${operand.name}" are only available in a route rule ` +
          "(GuardBuilder.match), not on a method; use a route rule, or compare `path`"
        );
      }
    }
    return;
  }
  if (node.kind === "not") {
    assertNoRouteParams(node.operand, decorator);
    return;
  }
  if (node.kind === "and" || node.kind === "or") {
    assertNoRouteParams(node.left, decorator);
    assertNoRouteParams(node.right, decorator);
  }
}

/**
 * @since 9.1.0
 * Require a rule to hold before a handler runs.
 *
 * The expression is parsed here, at class definition time, so a typo fails at boot and a request
 * only walks the resulting tree.
 *
 * @decorator
 * @function
 * @name Guard
 *
 * @param {string} expression
 * @returns {MethodDecorator}
 *
 * @example
 * \@GET("/<id>")
 * \@Guard("inGrant('EDITOR')")
 * read(@PathParam("id") id: string) {}
 */
export function Guard(expression: string): MethodDecorator {
  const parsed = parseExpression(expression);
  assertNoRouteParams(parsed, "@Guard");
  return createMethodInterceptor(Guard, GuardMethodInterceptor, {
    expression: parsed,
    source: expression
  } as RuleConfig);
}

/**
 * @since 9.1.0
 * Require a rule to hold after the handler produced a result, e.g.
 * `"result.owner == identity.name"`.
 *
 * @decorator
 * @function
 * @name GuardResult
 *
 * @param {string} expression
 * @returns {MethodDecorator}
 */
export function GuardResult(expression: string): MethodDecorator {
  const parsed = parseExpression(expression);
  assertNoRouteParams(parsed, "@GuardResult");
  return createMethodInterceptor(GuardResult, GuardMethodInterceptor, {
    expression: parsed,
    isResult: true,
    source: expression
  } as RuleConfig);
}

/**
 * @since 9.1.0
 * Allow the handler without an identity
 * @decorator
 * @function
 * @name Open
 *
 * @returns {MethodDecorator}
 */
export function Open(): MethodDecorator {
  return Guard("allow()");
}

/**
 * @since 9.1.0
 * Inject the identity of the current request into a handler parameter.
 *
 * Parameter only, on purpose: the identity is resolved by the guard chain, which runs *after* the
 * controller instance is constructed, so a property would still hold its initial value. The token is
 * resolved when the handler is called, which is why a parameter works.
 *
 * Named `CurrentIdentity` because `Identity` is the model type; a decorator and an interface cannot
 * share one name in a flat barrel export.
 *
 * @decorator
 * @function
 * @name CurrentIdentity
 *
 * @returns {ParameterDecorator}
 *
 * @example
 * me(@CurrentIdentity() who: Identity) {}
 */
export function CurrentIdentity(): ParameterDecorator {
  return createParameterDecorator(CurrentIdentity, {token: IDENTITY});
}

function ruleOf(
  allMetadata: Array<IMetadata>,
  propertyKey: string | symbol,
  decorator: Function
): RuleConfig | undefined {
  const record = allMetadata.find(item => item.propertyKey === propertyKey && item.decorator === decorator);
  return record?.args?.args as RuleConfig | undefined;
}

/**
 * @since 9.1.0
 * Read the guard rule of a method from class metadata
 * @param allMetadata
 * @param propertyKey
 */
export function readGuardRule(allMetadata: Array<IMetadata>, propertyKey: string | symbol): RuleConfig | undefined {
  return ruleOf(allMetadata, propertyKey, Guard);
}

/**
 * @since 9.1.0
 * Read the result guard rule of a method
 * @param allMetadata
 * @param propertyKey
 */
export function readGuardResultRule(
  allMetadata: Array<IMetadata>,
  propertyKey: string | symbol
): RuleConfig | undefined {
  return ruleOf(allMetadata, propertyKey, GuardResult);
}
