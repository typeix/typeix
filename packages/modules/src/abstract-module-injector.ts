import {getProviderName, IProvider} from "@typeix/di";
import {IModuleMetadata} from "./imodule";
import {moduleTokenOf} from "./module-graph";

/**
 * Abstract required interfaces
 */
interface Type<T> extends Function {
  new(...args: any[]): T;
}

/**
 * Abstract InjectorImpl interface
 */
interface InjectorImpl {
  get(provider: string, Class?: IProvider): any;
  get<P>(provider: Type<P>, Class?: IProvider): P;
  destroy(): void;
}
/**
 * @since 1.0.0
 * @function
 * @name AbstractModuleInjector
 *
 * @description
 * Dependency injector for modules
 *
 */
export class AbstractModuleInjector<T extends InjectorImpl> {
  protected _allModulesMetadata: Map<any, IModuleMetadata> = new Map();
  protected _providers: Map<any, T> = new Map();
  /**
   * The injector every module injector is a child of.
   *
   * Kept because it is the only place a value is visible from **every** module: module injectors
   * are siblings, and `get()` walks upward, so a write on one module injector is invisible to the
   * others while a write here reaches all of them.
   *
   * @since 9.7.0
   */
  protected _sharedInjector?: T;
  /**
   * What bootstrap contributors published, by kind.
   *
   * `interceptors` is opaque to this package - it is carried for the transport that consumes it.
   *
   * @since 9.7.0
   */
  protected _bootstrapContributions: {providers: Array<IProvider>; interceptors: Array<any>} = {
    providers: [],
    interceptors: []
  };
  /**
   * Modules whose import list is being walked right now.
   *
   * A module is registered in `_providers` only after its imports are resolved, so a cycle would
   * recurse until the stack runs out. Tracking the walk in progress turns that into a boot error
   * naming the cycle.
   *
   * @since 9.7.0
   */
  protected _initializing: Set<any> = new Set();
  /**
   * Tokens bound by `shared_providers` or by the explicit shared list.
   *
   * A declaration always beats a bootstrap contribution, in every phase.
   *
   * @since 9.7.0
   */
  protected _declaredShared: Set<any> = new Set();
  /**
   * Tokens a bootstrap contributor published.
   *
   * A later phase may replace what an earlier one published, so `after-graph` can refine a value
   * `before-graph` had to build without the graph. An application declaration is never in here.
   *
   * @since 9.7.0
   */
  protected _contributedShared: Set<any> = new Set();

  /**
   * The shared injector of this application graph
   * @returns the shared injector, `undefined` before the graph is built
   * @since 9.7.0
   */
  getSharedInjector(): T | undefined {
    return this._sharedInjector;
  }

  /**
   * What the bootstrap contributors of this graph published
   * @returns a copy, so a caller cannot corrupt the record
   * @since 9.7.0
   */
  getBootstrapContributions(): {providers: Array<IProvider>; interceptors: Array<any>} {
    return {
      providers: this._bootstrapContributions.providers.slice(),
      interceptors: this._bootstrapContributions.interceptors.slice()
    };
  }

  /**
   * Get module instance
   * @param {Function | IProvider} Class
   * @returns {any}
   */
  get(Class: Function | IProvider): any {
    const token: any = moduleTokenOf(Class);
    const injector: T | undefined = this._providers.get(token);
    /**
     * A shared provider is not a module: asking `get` for one used to fail with a `TypeError` on
     * `undefined`. Naming the token is actionable, and it is the mistake a caller actually makes.
     *
     * @since 9.7.0
     */
    if (injector === undefined) {
      throw new Error(`Module ${getProviderName(token) ?? String(token)} is not initialized`);
    }
    return injector.get(token);
  }

  /**
   * Return module injector
   * @param {IProvider | Function} Class
   * @returns {Injector}
   */
  getInjector(Class: Function | IProvider): T {
    return this._providers.get(moduleTokenOf(Class)) as T;
  }

  /**
   * Check if it has module
   * @param {IProvider | Function} Class
   * @returns {boolean}
   */
  has(Class: IProvider | Function): boolean {
    return this._providers.has(moduleTokenOf(Class));
  }

  /**
   * Remove module
   *
   * Returns false for a module that was never registered instead of throwing, so a caller
   * can use it defensively.
   *
   * @param {Function | IProvider} Class
   * @returns {boolean}
   */
  remove(Class: Function | IProvider): boolean {
    const token: any = moduleTokenOf(Class);
    if (!this._providers.has(token)) {
      return false;
    }
    this._providers.get(token)?.destroy();
    /**
     * The metadata goes with the injector: `getAllMetadata()` answers "every initialised module",
     * and a removed module is not one of them.
     *
     * @since 9.7.0
     */
    this._allModulesMetadata.delete(token);
    return this._providers.delete(token);
  }

  /**
   * Return all metadata, a copy so a caller cannot corrupt the injector through it
   */
  getAllMetadata(): Map<any, IModuleMetadata> {
    return new Map(this._allModulesMetadata);
  }
}
