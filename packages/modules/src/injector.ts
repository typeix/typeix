import {
  getProviderName,
  Injector,
  IProvider,
  shiftLeft,
  shiftRight,
  verifyProvider,
  verifyProviders
} from "@typeix/di";
import {isArray} from "@typeix/utils";
import {IModuleMetadata} from "./imodule";
import {AbstractModuleInjector} from "./abstract-module-injector";
import {SyncModuleInjector} from "./sync-injector";
import {ModuleScope, runAsyncScope} from "./scope";
import {cycleError, moduleMetadataOf, moduleTokenOf} from "./module-graph";
import {collectSharedProviders} from "./shared-providers";
import {
  BootstrapPhase,
  collectBootstrapContributors,
  IBootstrapContext,
  IModuleInjectorOptions,
  interceptorsOf,
  providersOf
} from "./bootstrap";

/**
 * @since 1.0.0
 * @function
 * @name ModuleInjector
 *
 * @description
 * Dependency injector for modules
 *
 */
export class ModuleInjector extends AbstractModuleInjector<Injector> {

  static Sync: typeof SyncModuleInjector = SyncModuleInjector;

  /**
   * Initialize module
   * @param {Function | IProvider} Class
   * @param {Function | IProvider} sharedProviders shared providers
   * @param {Array<any>} mutableKeys keys that can be mutated
   * @param {IModuleInjectorOptions} options bootstrap options, `config` is handed to contributors
   * @returns {ModuleInjector}
   */
  static async createAndResolve(
    Class: Function | IProvider,
    sharedProviders: Array<Function | IProvider>,
    mutableKeys: Array<any> = [],
    options: IModuleInjectorOptions = {}
  ): Promise<ModuleInjector> {
    const injector = new ModuleInjector();
    const sharedInjector = await injector.createAndResolveSharedProviders(sharedProviders, Class, options);
    await injector.createAndResolve(Class, sharedInjector, mutableKeys);
    await injector.runBootstrapPhase("after-graph", Class, options);
    return injector;
  }

  /**
   * Create a short lived scope with context providers for work outside a request.
   *
   * @param providers context providers visible inside the scope
   * @since 9.8.0
   */
  createScope(providers: Array<Function | IProvider> = []): ModuleScope {
    return new ModuleScope(this, providers);
  }

  /**
   * Run work in a scope and always dispose it.
   *
   * @param providers context providers visible inside the scope
   * @param work callback receiving the scope
   * @since 9.8.0
   */
  runInScope<T>(
    providers: Array<Function | IProvider>,
    work: (scope: ModuleScope) => Promise<T> | T
  ): Promise<T> {
    return runAsyncScope(this, providers, work);
  }

  /**
   * Create and resolve shared providers
   *
   * Two sources feed the shared injector, in this order: the `shared_providers` declared anywhere in
   * the import graph, then the explicit list this method is called with. Declarations win - the
   * explicit list is what a transport adds on top - because `createAndResolve` never overwrites a
   * token that is already bound.
   *
   * @param {Array<Function | IProvider>} providers explicit shared providers
   * @param {Function | IProvider} Class root module, whose graph is scanned
   * @param {IModuleInjectorOptions} options bootstrap options
   */
  async createAndResolveSharedProviders(
    providers: Array<Function | IProvider>,
    Class?: Function | IProvider,
    options: IModuleInjectorOptions = {}
  ): Promise<Injector> {
    const injector: Injector = new Injector();
    injector.set(ModuleInjector, this);
    this._sharedInjector = injector;
    if (Class !== undefined) {
      for (const provider of collectSharedProviders(Class)) {
        await injector.createAndResolve(provider, []);
        this._declaredShared.add(provider.provide);
      }
    }
    for (const provider of verifyProviders(providers)) {
      await injector.createAndResolve(provider, []);
      this._declaredShared.add(provider.provide);
    }
    await this.runBootstrapPhase("before-graph", Class, options);
    return injector;
  }

  /**
   * Run the bootstrap contributors of one phase
   *
   * @param {BootstrapPhase} phase the phase to run
   * @param {Function | IProvider} Class root module
   * @param {IModuleInjectorOptions} options bootstrap options
   */
  async runBootstrapPhase(
    phase: BootstrapPhase,
    Class?: Function | IProvider,
    options: IModuleInjectorOptions = {}
  ): Promise<void> {
    const shared: Injector | undefined = this._sharedInjector;
    if (shared === undefined || Class === undefined) {
      return;
    }
    const rootClass: Function = verifyProvider(Class).provide as Function;
    const context: IBootstrapContext = {
      phase,
      shared,
      isSync: false,
      rootClass,
      config: options.config,
      moduleInjector: phase === "after-graph" ? this : undefined,
      injector: phase === "after-graph" ? this.getInjector(Class) : undefined
    };
    /**
     * Every contributor of the phase runs first, and only then is anything installed.
     *
     * Contributor order is dependencies first, so a module declared closer to the root comes later
     * and its provider for a token replaces the earlier one - a `Map` re-insert puts the winner at
     * the end, which keeps "install dependencies before dependents" true.
     */
    const pending: Map<any, IProvider> = new Map();
    for (const contributor of collectBootstrapContributors(rootClass, phase)) {
      const contribution = await contributor(context);
      for (const provider of providersOf(contribution).map(verifyProvider)) {
        pending.delete(provider.provide);
        pending.set(provider.provide, provider);
        this._bootstrapContributions.providers.push(provider);
      }
      const interceptors = interceptorsOf(contribution);
      if (interceptors.length > 0) {
        this._bootstrapContributions.interceptors.push(...interceptors);
      }
    }
    for (const provider of pending.values()) {
      /**
       * A declaration owns its token in every phase, so nothing is installed for it - the loop is
       * skipped rather than attempted, because `createAndResolve` would only return the declaration.
       */
      if (this._declaredShared.has(provider.provide)) {
        continue;
      }
      if (this._contributedShared.has(provider.provide)) {
        /** a later phase refines what an earlier one published, built against the shared injector */
        shared.override(provider.provide, await this.buildAgainst(shared, provider));
        continue;
      }
      await shared.createAndResolve(provider, []);
      this._contributedShared.add(provider.provide);
    }
  }

  /**
   * Initialize modules
   * @param {Function | IProvider} Class
   * @param {Injector} sharedInjector
   * @param {Array<any>} mutableKeys
   * @returns {Injector}
   */
  async createAndResolve(Class: Function | IProvider, sharedInjector: Injector, mutableKeys: Array<any> = []): Promise<Injector> {
    const token: any = moduleTokenOf(Class);
    if (this.has(token)) {
      throw new Error(`Module ${getProviderName(token)} is already initialized`);
    }
    if (this._initializing.has(token)) {
      throw cycleError(this._initializing, token);
    }
    this._initializing.add(token);
    try {
      const provider: IProvider = verifyProvider(token);
      const config: IModuleMetadata = moduleMetadataOf(token);
      let moduleProviders: Array<IProvider> = verifyProviders(config.providers ?? []);
      const injector = new Injector(sharedInjector, mutableKeys);
      moduleProviders = await this.processImportsAndExports(moduleProviders, config, sharedInjector, mutableKeys);
      // shared must be after import & export is processed
      injector.setName(provider);
      await injector.createAndResolve(provider, moduleProviders);
      this._providers.set(token, injector);
      this._allModulesMetadata.set(token, config);
      return injector;
    } finally {
      this._initializing.delete(token);
    }
  }

  /**
   * Process Module imports
   * @param providers
   * @param config
   * @param sharedInjector
   * @param mutableKeys
   * @private
   */
  private async processImportsAndExports(
    providers: Array<IProvider>,
    config: IModuleMetadata,
    sharedInjector: Injector,
    mutableKeys: Array<any> = []
  ): Promise<Array<IProvider>> {
    let exportedProviders: Array<IProvider> = [];
    if (isArray(config.imports)) {
      for (const importModule of verifyProviders(config.imports)) {
        const importedProvider: IProvider = verifyProvider(importModule);
        const importedConfig: IModuleMetadata = moduleMetadataOf(importedProvider);
        /**
         * Initialize modules recursive, deep traversal
         */
        if (!this.has(importedProvider)) {
          await this.createAndResolve(importedProvider, sharedInjector, mutableKeys);
        }
        if (isArray(importedConfig.exports)) {
          exportedProviders = shiftLeft(
            exportedProviders,
            verifyProviders(importedConfig.exports).map((exportedProvider: IProvider) => {
              return {
                provide: exportedProvider.provide,
                useValue: this.getInjector(importedProvider).get(exportedProvider.provide)
              };
            })
          );
        }
      }
    }
    /**
     * Exported providers are copied into the importing module as `useValue` bindings and must be
     * bound before the module's own providers are constructed, otherwise a provider that injects
     * an imported export fails at boot. `shiftRight` keeps the module's own providers after the
     * exports and drops an export whose token the module already declares itself.
     */
    return exportedProviders.length === 0 ? providers : shiftRight(providers, exportedProviders);
  }

  /**
   * Build a provider whose token is already bound
   *
   * The build needs its own injector, because `createAndResolve` answers the bound value instead of
   * building a second one. A dependency the shared injector already provides is copied in first, so
   * a refinement reuses it - the same way the first install does - instead of constructing a second
   * instance.
   *
   * @param shared the shared injector
   * @param provider the provider to build
   */
  private async buildAgainst(shared: Injector, provider: IProvider): Promise<any> {
    const scratch: Injector = new Injector(shared);
    for (const dependency of verifyProviders(provider.providers ?? [])) {
      if (shared.has(dependency.provide)) {
        scratch.set(dependency.provide, shared.get(dependency.provide));
      }
    }
    return scratch.createAndResolve(provider, []);
  }
}
