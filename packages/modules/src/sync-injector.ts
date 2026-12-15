import {
  getProviderName,
  Injector,
  IProvider,
  SyncInjector,
  shiftLeft,
  shiftRight,
  verifyProvider,
  verifyProviders
} from "@typeix/di";
import {isArray} from "@typeix/utils";
import {IModuleMetadata} from "./imodule";
import {AbstractModuleInjector} from "./abstract-module-injector";
import {ModuleInjector} from "./injector";
import {runSyncScope, SyncModuleScope} from "./scope";
import {cycleError, moduleMetadataOf, moduleTokenOf} from "./module-graph";
import {collectSharedProviders} from "./shared-providers";
import {
  BootstrapPhase,
  collectBootstrapContributors,
  IBootstrapContext,
  IModuleInjectorOptions,
  interceptorsOf,
  isThenable,
  providersOf
} from "./bootstrap";

/**
 * @since 1.0.0
 * @function
 * @name SyncModuleInjector
 *
 * @description
 * Dependency injector for modules
 *
 */
export class SyncModuleInjector extends AbstractModuleInjector<SyncInjector> {
  /**
   * Initialize module
   * @param {Function | IProvider} Class
   * @param {Function | IProvider} sharedProviders shared providers
   * @param {Array<any>} mutableKeys keys that can be mutated
   * @param {IModuleInjectorOptions} options bootstrap options, `config` is handed to contributors
   * @returns {ModuleInjector}
   */
  static createAndResolve(
    Class: Function | IProvider,
    sharedProviders: Array<Function | IProvider>,
    mutableKeys: Array<any> = [],
    options: IModuleInjectorOptions = {}
  ) {
    const injector = new SyncModuleInjector();
    const sharedInjector = injector.createAndResolveSharedProviders(sharedProviders, Class, options);
    injector.createAndResolve(Class, sharedInjector, mutableKeys);
    injector.runBootstrapPhase("after-graph", Class, options);
    return injector;
  }

  /**
   * Create a short lived synchronous scope with context providers.
   *
   * @param providers context providers visible inside the scope
   * @since 9.8.0
   */
  createScope(providers: Array<Function | IProvider> = []): SyncModuleScope {
    return new SyncModuleScope(this, providers);
  }

  /**
   * Run work in a synchronous scope and always dispose it.
   *
   * @param providers context providers visible inside the scope
   * @param work callback receiving the scope
   * @since 9.8.0
   */
  runInScope<T>(
    providers: Array<Function | IProvider>,
    work: (scope: SyncModuleScope) => T
  ): T {
    return runSyncScope(this, providers, work);
  }

  /**
   * Create and resolve shared providers
   *
   * Declarations from the import graph first, then the explicit list - the same order
   * {@link ModuleInjector.createAndResolveSharedProviders} uses.
   *
   * @param {Array<Function | IProvider>} providers explicit shared providers
   * @param {Function | IProvider} Class root module, whose graph is scanned
   * @param {IModuleInjectorOptions} options bootstrap options
   */
  createAndResolveSharedProviders(
    providers: Array<Function | IProvider>,
    Class?: Function | IProvider,
    options: IModuleInjectorOptions = {}
  ): SyncInjector {
    const injector: SyncInjector = new Injector.Sync();
    injector.set(ModuleInjector, this);
    this._sharedInjector = injector;
    if (Class !== undefined) {
      for (const provider of collectSharedProviders(Class)) {
        injector.createAndResolve(provider, []);
        this._declaredShared.add(provider.provide);
      }
    }
    for (const provider of verifyProviders(providers)) {
      injector.createAndResolve(provider, []);
      this._declaredShared.add(provider.provide);
    }
    this.runBootstrapPhase("before-graph", Class, options);
    return injector;
  }

  /**
   * Run the bootstrap contributors of one phase
   *
   * A contributor that returns a Promise is refused: `SyncInjector` does not await, so the Promise
   * would become the provider value and every consumer would get an unresolved one.
   *
   * @param {BootstrapPhase} phase the phase to run
   * @param {Function | IProvider} Class root module
   * @param {IModuleInjectorOptions} options bootstrap options
   */
  runBootstrapPhase(
    phase: BootstrapPhase,
    Class?: Function | IProvider,
    options: IModuleInjectorOptions = {}
  ): void {
    const shared: SyncInjector | undefined = this._sharedInjector;
    if (shared === undefined || Class === undefined) {
      return;
    }
    const rootClass: Function = verifyProvider(Class).provide as Function;
    const context: IBootstrapContext = {
      phase,
      shared,
      isSync: true,
      rootClass,
      config: options.config,
      moduleInjector: phase === "after-graph" ? this : undefined,
      injector: phase === "after-graph" ? this.getInjector(Class) : undefined
    };
    /**
     * Every contributor of the phase runs first, and only then is anything installed - the same
     * rule {@link ModuleInjector.runBootstrapPhase} follows: the last contributor of a token wins,
     * and nothing is written twice on the injector.
     */
    const pending: Map<any, IProvider> = new Map();
    for (const contributor of collectBootstrapContributors(rootClass, phase)) {
      const contribution = contributor(context);
      if (isThenable(contribution)) {
        throw new Error(
          "@typeix/modules: a bootstrap contributor returned a Promise under useSyncInjector, " +
          "the sync injector cannot await it - make the contributor synchronous or boot with the async injector"
        );
      }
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
      /** the same ownership rules as {@link ModuleInjector.runBootstrapPhase} */
      if (this._declaredShared.has(provider.provide)) {
        continue;
      }
      if (this._contributedShared.has(provider.provide)) {
        shared.override(provider.provide, this.buildAgainst(shared, provider));
        continue;
      }
      shared.createAndResolve(provider, []);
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
  createAndResolve(Class: Function | IProvider, sharedInjector: SyncInjector, mutableKeys: Array<any> = []): void {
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
      const injector = new Injector.Sync(sharedInjector, mutableKeys);
      moduleProviders = this.processImportsAndExports(moduleProviders, config, sharedInjector, mutableKeys);
      // create local module injector
      injector.setName(provider);
      injector.createAndResolve(provider, moduleProviders);
      this._providers.set(token, injector);
      this._allModulesMetadata.set(token, config);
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
  private processImportsAndExports(
    providers: Array<IProvider>,
    config: IModuleMetadata,
    sharedInjector: SyncInjector,
    mutableKeys: Array<any> = []
  ): Array<IProvider> {
    let exportedProviders: Array<IProvider> = [];
    if (isArray(config.imports)) {
      for (const importModule of verifyProviders(config.imports)) {
        const importedProvider: IProvider = verifyProvider(importModule);
        const importedConfig: IModuleMetadata = moduleMetadataOf(importedProvider);
        /**
         * Initialize modules recursive, deep traversal
         */
        if (!this.has(importedProvider)) {
          this.createAndResolve(importedProvider, sharedInjector, mutableKeys);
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
   * The sync twin of {@link ModuleInjector.buildAgainst}: a dependency the shared injector already
   * provides is copied into the build injector first, so a refinement reuses it.
   *
   * @param shared the shared injector
   * @param provider the provider to build
   */
  private buildAgainst(shared: SyncInjector, provider: IProvider): any {
    const scratch: SyncInjector = new Injector.Sync(shared);
    for (const dependency of verifyProviders(provider.providers ?? [])) {
      if (shared.has(dependency.provide)) {
        scratch.set(dependency.provide, shared.get(dependency.provide));
      }
    }
    return scratch.createAndResolve(provider, []);
  }
}
