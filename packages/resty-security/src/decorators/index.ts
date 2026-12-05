import {createMethodInterceptor, Interceptor, Method} from "@typeix/di";
import {createParameterDecorator, IMetadata} from "@typeix/metadata";
import {RouterError} from "@typeix/resty";
import {parseExpression, ExpressionNode} from "../expression/parser";
import {evaluateExpression} from "../expression/evaluate";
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
      if (!evaluateExpression(config.expression, {identity, result})) {
        throw new RouterError(`Forbidden: ${config.source}`, 403);
      }
      return result;
    }
    if (!evaluateExpression(config.expression, {identity, params: this.paramsOf(method.methodArgs)})) {
      throw new RouterError(`Forbidden: ${config.source}`, 403);
    }
    return await method.invoke();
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

  /**
   * Route parameters, when the handler was called with an object of them
   * @param methodArgs
   * @private
   */
  private paramsOf(methodArgs: any): Record<string, any> {
    const [first] = Array.isArray(methodArgs) ? methodArgs : [];
    return first !== null && typeof first === "object" && !Array.isArray(first) ? first : {};
  }
}

/**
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
 * \@Guard("inGrant('EDITOR') or #id == identity.name")
 * read(@PathParam("id") id: string) {}
 */
export function Guard(expression: string): MethodDecorator {
  return createMethodInterceptor(Guard, GuardMethodInterceptor, {
    expression: parseExpression(expression),
    source: expression
  } as RuleConfig);
}

/**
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
  return createMethodInterceptor(GuardResult, GuardMethodInterceptor, {
    expression: parseExpression(expression),
    isResult: true,
    source: expression
  } as RuleConfig);
}

/**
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
 * Read the guard rule of a method from class metadata
 * @param allMetadata
 * @param propertyKey
 */
export function readGuardRule(allMetadata: Array<IMetadata>, propertyKey: string | symbol): RuleConfig | undefined {
  return ruleOf(allMetadata, propertyKey, Guard);
}

/**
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
