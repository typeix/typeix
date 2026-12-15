import {Injector, IProvider, SyncInjector, verifyProvider, verifyProviders} from "@typeix/di";
import {isThenable} from "./bootstrap";
import {ModuleInjector} from "./injector";
import {SyncModuleInjector} from "./sync-injector";

/**
 * Find the module that declares a provider token.
 * @param moduleInjector the application module injector
 * @param token the provider token
 */
function moduleOfProvider(moduleInjector: {getAllMetadata(): Map<any, any>}, token: any): Function | undefined {
  for (const [moduleClass, metadata] of moduleInjector.getAllMetadata()) {
    const lists = [...(metadata?.providers ?? []), ...(metadata?.controllers ?? [])];
    for (const provider of verifyProviders(lists)) {
      if (provider.provide === token) {
        return moduleClass;
      }
    }
  }
  return undefined;
}

/**
 * @since 9.8.0
 * @class
 * @name ModuleScope
 *
 * @description
 * A short lived child injector per module, used for work outside an HTTP request.
 *
 * Background jobs, queue consumers and scheduled tasks need the same dependency wiring a request
 * has: module providers, `@Inject()` constructor dependencies and context values such as a tenant.
 * A scope keeps one child injector per module, sets the context providers on it, and creates
 * instances through that child so context tokens resolve while shared and module singletons are
 * not duplicated.
 *
 * Every child is detached and destroyed by `dispose()`, which `runInScope` always calls.
 */
export class ModuleScope {
  protected readonly injectors: Map<Function, Injector> = new Map();
  protected destroyed = false;

  constructor(
    protected readonly moduleInjector: ModuleInjector,
    protected readonly contextProviders: Array<IProvider | Function> = []
  ) {
  }

  /**
   * The child injector of a module, created (with context values installed) on first use.
   * @param moduleClass the module that owns the provider
   */
  async injectorFor(moduleClass: Function): Promise<Injector> {
    if (this.destroyed) {
      throw new Error("@typeix/modules: the scope was already disposed");
    }
    const existing = this.injectors.get(moduleClass);
    if (existing !== undefined) {
      return existing;
    }
    const parent = this.moduleInjector.getInjector(moduleClass);
    if (parent === undefined) {
      throw new Error(`@typeix/modules: module ${(moduleClass as any)?.name ?? String(moduleClass)} is not initialized`);
    }
    const injector = new Injector(parent as any, []);
    (parent as any).addChild(injector);
    for (const provider of this.contextProviders) {
      await injector.createAndResolve(verifyProvider(provider), []);
    }
    this.injectors.set(moduleClass, injector);
    return injector;
  }

  /**
   * Resolve a provider inside this scope.
   *
   * A shared provider is returned as its existing singleton; a module provider is built in the
   * module's scoped child injector so context values are visible to it.
   *
   * @param Class the provider class or provider definition
   * @param moduleClass optional module that declares it; looked up when omitted
   */
  async resolve<T = any>(Class: Function | IProvider, moduleClass?: Function): Promise<T> {
    if (this.destroyed) {
      throw new Error("@typeix/modules: the scope was already disposed");
    }
    const provider = verifyProvider(Class);
    const token = provider.provide;
    const owning = moduleClass ?? moduleOfProvider(this.moduleInjector, token);
    if (owning === undefined) {
      const shared: any = this.moduleInjector.getSharedInjector();
      if (shared !== undefined && shared.has(token)) {
        return shared.get(token);
      }
      throw new Error(`@typeix/modules: no module of this application declares ${String(token)}`);
    }
    const injector = await this.injectorFor(owning);
    return await injector.createAndResolve(provider, []);
  }

  /**
   * Read a token, preferring the scoped child injector and falling back to its module injector.
   * @param token provider token
   * @param moduleClass module to consult; defaults to the declaring module
   */
  get<T = any>(token: any, moduleClass?: Function): T {
    if (this.destroyed) {
      throw new Error("@typeix/modules: the scope was already disposed");
    }
    const scopedToken = this.findScopedToken(token, moduleClass);
    if (scopedToken !== undefined) {
      return scopedToken.get(token);
    }
    const context = this.contextProviders.map(verifyProvider).find(provider => provider.provide === token);
    if (context !== undefined && Object.prototype.hasOwnProperty.call(context, "useValue")) {
      return context.useValue;
    }
    const owning = moduleClass ?? moduleOfProvider(this.moduleInjector, token);
    if (owning !== undefined) {
      const moduleInjector = this.moduleInjector.getInjector(owning);
      if (moduleInjector !== undefined) {
        try {
          return moduleInjector.get(token);
        } catch {
          /** keep looking on the shared injector */
        }
      }
    }
    const shared: any = this.moduleInjector.getSharedInjector();
    if (shared !== undefined && shared.has(token)) {
      return shared.get(token);
    }
    throw new Error(`@typeix/modules: no provider for ${String(token)} in the scope`);
  }

  /**
   * Whether the token is visible from the scope.
   * @param token provider token
   */
  has(token: any): boolean {
    if (this.findScopedToken(token) !== undefined) {
      return true;
    }
    if (this.contextProviders.some(provider => verifyProvider(provider).provide === token)) {
      return true;
    }
    const owning = moduleOfProvider(this.moduleInjector, token);
    if (owning !== undefined) {
      const moduleInjector = this.moduleInjector.getInjector(owning);
      if (moduleInjector !== undefined && moduleInjector.has(token)) {
        return true;
      }
    }
    const shared: any = this.moduleInjector.getSharedInjector();
    return shared !== undefined && shared.has(token);
  }

  /**
   * Destroy every child injector and detach it from its module injector.
   */
  dispose(): void {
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
   * The scoped child injector that holds a context token, when there is one.
   */
  private findScopedToken(token: any, moduleClass?: Function): Injector | undefined {
    if (moduleClass !== undefined) {
      const scoped = this.injectors.get(moduleClass);
      return scoped !== undefined && scoped.has(token) ? scoped : undefined;
    }
    for (const injector of this.injectors.values()) {
      if (injector.has(token)) {
        return injector;
      }
    }
    return undefined;
  }

}

/**
 * @since 9.8.0
 * @class
 * @name SyncModuleScope
 *
 * @description
 * The synchronous twin of {@link ModuleScope} for applications booted with `useSyncInjector`.
 */
export class SyncModuleScope {
  protected readonly injectors: Map<Function, SyncInjector> = new Map();
  protected destroyed = false;
  protected readonly contextProviders: Array<IProvider | Function>;

  constructor(
    protected readonly moduleInjector: SyncModuleInjector,
    contextProviders: Array<IProvider | Function> = []
  ) {
    this.contextProviders = contextProviders;
  }

  injectorFor(moduleClass: Function): SyncInjector {
    if (this.destroyed) {
      throw new Error("@typeix/modules: the scope was already disposed");
    }
    const existing = this.injectors.get(moduleClass);
    if (existing !== undefined) {
      return existing;
    }
    const parent = this.moduleInjector.getInjector(moduleClass);
    if (parent === undefined) {
      throw new Error(`@typeix/modules: module ${(moduleClass as any)?.name ?? String(moduleClass)} is not initialized`);
    }
    const injector: SyncInjector = new SyncInjector(parent as any, []);
    (parent as any).addChild(injector);
    for (const provider of this.contextProviders) {
      injector.createAndResolve(verifyProvider(provider), []);
    }
    this.injectors.set(moduleClass, injector);
    return injector;
  }

  resolve<T = any>(Class: Function | IProvider, moduleClass?: Function): T {
    if (this.destroyed) {
      throw new Error("@typeix/modules: the scope was already disposed");
    }
    const provider = verifyProvider(Class);
    const token = provider.provide;
    const owning = moduleClass ?? moduleOfProvider(this.moduleInjector, token);
    if (owning === undefined) {
      const shared: any = this.moduleInjector.getSharedInjector();
      if (shared !== undefined && shared.has(token)) {
        return shared.get(token);
      }
      throw new Error(`@typeix/modules: no module of this application declares ${String(token)}`);
    }
    return this.injectorFor(owning).createAndResolve(provider, []);
  }

  get<T = any>(token: any, moduleClass?: Function): T {
    if (this.destroyed) {
      throw new Error("@typeix/modules: the scope was already disposed");
    }
    const scopedToken = this.findScopedToken(token, moduleClass);
    if (scopedToken !== undefined) {
      return scopedToken.get(token);
    }
    const context = this.contextProviders.map(verifyProvider).find(provider => provider.provide === token);
    if (context !== undefined && Object.prototype.hasOwnProperty.call(context, "useValue")) {
      return context.useValue;
    }
    const owning = moduleClass ?? moduleOfProvider(this.moduleInjector, token);
    if (owning !== undefined) {
      const moduleInjector = this.moduleInjector.getInjector(owning);
      if (moduleInjector !== undefined) {
        try {
          return moduleInjector.get(token);
        } catch {
          /** keep looking on the shared injector */
        }
      }
    }
    const shared: any = this.moduleInjector.getSharedInjector();
    if (shared !== undefined && shared.has(token)) {
      return shared.get(token);
    }
    throw new Error(`@typeix/modules: no provider for ${String(token)} in the scope`);
  }

  has(token: any): boolean {
    if (this.findScopedToken(token) !== undefined) {
      return true;
    }
    if (this.contextProviders.some(provider => verifyProvider(provider).provide === token)) {
      return true;
    }
    const owning = moduleOfProvider(this.moduleInjector, token);
    if (owning !== undefined) {
      const moduleInjector = this.moduleInjector.getInjector(owning);
      if (moduleInjector !== undefined && moduleInjector.has(token)) {
        return true;
      }
    }
    const shared: any = this.moduleInjector.getSharedInjector();
    return shared !== undefined && shared.has(token);
  }

  dispose(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    for (const injector of this.injectors.values()) {
      injector.destroy();
    }
    this.injectors.clear();
  }

  private findScopedToken(token: any, moduleClass?: Function): SyncInjector | undefined {
    if (moduleClass !== undefined) {
      const scoped = this.injectors.get(moduleClass);
      return scoped !== undefined && scoped.has(token) ? scoped : undefined;
    }
    for (const injector of this.injectors.values()) {
      if (injector.has(token)) {
        return injector;
      }
    }
    return undefined;
  }

}

/**
 * Run work in a module scope and always dispose it.
 *
 * @param moduleInjector the application module injector
 * @param providers context providers visible inside the scope
 * @param work the callback
 * @since 9.8.0
 */
export async function runAsyncScope<T>(
  moduleInjector: ModuleInjector,
  providers: Array<IProvider | Function>,
  work: (scope: ModuleScope) => Promise<T> | T
): Promise<T> {
  const moduleScope = new ModuleScope(moduleInjector, providers);
  try {
    return await work(moduleScope);
  } finally {
    moduleScope.dispose();
  }
}

/**
 * The synchronous counterpart of {@link runAsyncScope}.
 *
 * When the callback returns a Promise the scope is disposed after it settles and the Promise is
 * returned unchanged; a synchronous callback gets its value back synchronously.
 *
 * @param moduleInjector the application module injector
 * @param providers context providers visible inside the scope
 * @param work the callback
 * @since 9.8.0
 */
export function runSyncScope<T>(
  moduleInjector: SyncModuleInjector,
  providers: Array<IProvider | Function>,
  work: (scope: SyncModuleScope) => T
): T {
  const moduleScope = new SyncModuleScope(moduleInjector, providers);
  let result: T;
  try {
    result = work(moduleScope);
  } catch (error) {
    moduleScope.dispose();
    throw error;
  }
  if (isThenable(result)) {
    return (result as any).finally(() => moduleScope.dispose());
  }
  moduleScope.dispose();
  return result;
}
