import {Injector, IProvider, verifyProvider} from "@typeix/di";
import {TELEMETRY} from "@typeix/resty";
import {isDefined} from "@typeix/utils";
import {AiToolDefinition} from "../interfaces";

/**
 * @since 9.6.0
 * @interface
 * @name AiToolInstance
 *
 * @description
 * A toolset instance plus the injector that owns it, because binding a tool argument needs the
 * same injector the instance was built from.
 */
export interface AiToolInstance {
  instance: any;
  injector: Injector;
}

/**
 * @since 9.6.0
 * @class
 * @name AiToolScope
 *
 * @description
 * One child injector per module per request, for the toolset instances.
 *
 * Resty builds a fresh injector for every request and destroys it on `response.finish`; this
 * reproduces that for the tool calls, where one route handler serves a whole model loop. Module
 * providers stay shared because a child injector delegates unresolved tokens to its parent - only
 * the toolsets, and anything they create, are per request.
 *
 * The shape is the one `@typeix/resty-graphql` uses for its resolvers, down to the `addChild` call
 * that makes `destroy()` able to detach: without it `detach()` would splice an unrelated entry out
 * of the parent children list.
 */
export class AiToolScope {
  private readonly injectors = new Map<Function, Injector>();
  private destroyed = false;

  constructor(
    private readonly moduleInjector: any,
    private readonly request: any,
    private readonly response: any,
    private readonly contextProviders: Array<IProvider | Function> = []
  ) {
  }

  /**
   * Build the toolset instance of one tool, once per request.
   *
   * @param definition the tool to serve
   * @returns the instance and the injector that owns it
   * @throws Error when the scope was already destroyed, which happens when a tool outlives the
   *         request - a fire and forget call inside a tool, most often
   */
  async instanceOf(definition: AiToolDefinition): Promise<AiToolInstance> {
    if (this.destroyed) {
      throw new Error(
        `@typeix/resty-ai: the request scope was already destroyed, the tool ${String(definition.method)} of ` +
        `${definition.toolClass.name} cannot be used`
      );
    }
    const injector = await this.injectorFor(definition.module);
    const instance = await injector.createAndResolve(definition.provider, []);
    return {instance, injector};
  }

  /**
   * Whether a toolset instance was built for this request.
   * @param module the module that declares it
   */
  has(module: Function): boolean {
    return this.injectors.has(module);
  }

  /**
   * The application telemetry provider, when one was published.
   * @since 9.8.0
   */
  telemetry(): any {
    const shared: any = this.moduleInjector?.getSharedInjector?.();
    return shared !== undefined && shared !== null && shared.has(TELEMETRY) ? shared.get(TELEMETRY) : undefined;
  }

  /**
   * Destroy every child injector and detach it from the module injector.
   *
   * Called on `response.finish` and on `response.close`, so a client that disconnects mid generation
   * does not leave a toolset holding a request alive.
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
   * @param module the module that declares the toolset
   */
  private async injectorFor(module: Function): Promise<Injector> {
    const existing = this.injectors.get(module);
    if (existing) {
      return existing;
    }
    const parent: Injector = this.moduleInjector.getInjector(module);
    if (!isDefined(parent)) {
      throw new Error(
        `@typeix/resty-ai: the module ${(module as any)?.name} of the tool ${String(module)} is not initialized`
      );
    }
    const injector = new Injector(parent, []);
    parent.addChild(injector);
    /**
     * Request and response are set the way `Router#pipe` does it, so a toolset can inject them like
     * a controller can.
     *
     * The `has` guard is not decoration: `Injector.set` refuses a key that is already defined, and a
     * mock server can hand out two fakes built from one class - the first one wins, and it is the
     * object of this scope either way.
     */
    if (isDefined(this.request?.constructor) && !injector.has(this.request.constructor)) {
      injector.set(this.request.constructor, this.request);
    }
    if (isDefined(this.response?.constructor) && !injector.has(this.response.constructor)) {
      injector.set(this.response.constructor, this.response);
    }
    for (const provider of this.contextProviders) {
      await injector.createAndResolve(verifyProvider(provider), []);
    }
    this.injectors.set(module, injector);
    return injector;
  }
}
