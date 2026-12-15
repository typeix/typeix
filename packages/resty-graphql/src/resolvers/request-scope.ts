import {Injector} from "@typeix/di";
import {isDefined} from "@typeix/utils";
import {ResolverDefinition} from "./resolver-scanner";

/**
 * Symbol under which the per request scope is stored on the graphql context
 */
export const REQUEST_SCOPE = Symbol.for("@typeix:resty-graphql:scope");

/**
 * @since 9.0.0
 * @interface
 * @name ResolverInstance
 *
 * @description
 * A resolver instance plus the injector that owns it, argument binding must use the same one
 */
export interface ResolverInstance {
  instance: any;
  injector: Injector;
}

/**
 * Resolver scope of a definition, defaults to request
 * @param definition
 */
export function scopeOf(definition: ResolverDefinition): "request" | "singleton" {
  return definition.options?.scope === "singleton" ? "singleton" : "request";
}

/**
 * @since 9.0.0
 * @class
 * @name RequestScope
 * @constructor
 *
 * @description
 * One child injector per module per http request.
 *
 * Resty builds a fresh injector for every request and destroys it on `response.finish`;
 * this reproduces that for graphql, where the single route handler serves every
 * operation. Module providers stay shared because the child injector delegates
 * unresolved tokens to its parent, only the resolvers (and anything they create) are
 * per request.
 */
export class RequestScope {
  private readonly injectors = new Map<Function, Injector>();
  private destroyed = false;

  constructor(
    private readonly moduleInjector: any,
    private readonly request: any,
    private readonly response: any,
    private readonly requestInjector?: Injector
  ) {
  }

  /**
   * Resolve a resolver instance for this request
   * @param definition
   */
  async instanceOf(definition: ResolverDefinition): Promise<ResolverInstance> {
    if (this.destroyed) {
      throw new Error(
        `@typeix/resty-graphql: request scope was already destroyed, resolver ${definition.resolverClass.name} cannot be used`
      );
    }
    const injector = this.injectorFor(definition.module);
    const instance = await injector.createAndResolve(definition.provider, []);
    return {instance, injector};
  }

  /**
   * Destroy every child injector, detaching it from the module injector
   */
  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    for (const injector of this.injectors.values()) {
      injector.destroy();
    }
    this.injectors.clear();
  }

  /**
   * Get or create the child injector of a module.
   *
   * The child has to be registered with `addChild`, otherwise `destroy()` cannot detach it
   * and `detach()` would splice an unrelated entry out of the parent children list.
   *
   * @param module
   * @private
   */
  private injectorFor(module: Function): Injector {
    const existing = this.injectors.get(module);
    if (existing) {
      return existing;
    }
    const parent: Injector = this.moduleInjector.getInjector(module);
    if (!isDefined(parent)) {
      throw new Error(
        `@typeix/resty-graphql: module ${(module as any)?.name} of the resolver is not initialized`
      );
    }
    const injector = new Injector(parent, []);
    parent.addChild(injector);
    /**
     * A resolver injector is parented to the shared module injector, so request-scoped values the
     * HTTP request injector holds (identity, identity context, request, response, resolved route)
     * would otherwise be invisible to a request-scoped resolver. Copy the request injector's
     * local bindings so a resolver sees the same request bindings a controller does.
     */
    if (isDefined(this.requestInjector)) {
      for (const [key, value] of this.requestInjector.getLocalProviders()) {
        /** the injector's own token must keep pointing at the resolver injector */
        if (key !== Injector) {
          injector.override(key, value);
        }
      }
    } else {
      /**
       * Without a request injector, fall back to binding request and response the same way
       * @typeix/router Router#pipe does it.
       */
      if (isDefined(this.request?.constructor)) {
        injector.set(this.request.constructor, this.request);
      }
      if (isDefined(this.response?.constructor)) {
        injector.set(this.response.constructor, this.response);
      }
    }
    this.injectors.set(module, injector);
    return injector;
  }
}
