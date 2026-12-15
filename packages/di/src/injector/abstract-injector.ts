import {IProvider, Type} from "../interfaces";
import {
  getProviderName,
  ProviderList
} from "../helpers/provider";
import {isArray, isDefined, isTruthy, isUndefined} from "@typeix/utils";

interface InjectorImpl {
  getInjectorsByProvider(provider: IProvider): Array<InjectorImpl>;
  getChildren(): Array<InjectorImpl>;
  getParent(): InjectorImpl | undefined;
  setParent(injector: InjectorImpl): void;
  removeChild(injector: InjectorImpl): boolean;
  destroy(): void;
  get(provider: string, Class?: IProvider): any;
  get<P>(provider: Type<P>, Class?: IProvider): P;
}
/**
 * Main injector logic
 */
export abstract class AbstractInjector<T extends InjectorImpl> implements InjectorImpl {
  protected _name?: string | null;
  protected _providers: ProviderList;
  protected _children: Array<InjectorImpl> = [];
  /**
   * Membership index of `_children`.
   *
   * A child can be constructed with a parent (`new Injector(parent)`) without being
   * registered, so the parent pointer alone cannot answer "is this already a child".
   * Keeping a Set makes that check O(1) instead of an indexOf scan.
   */
  protected _childrenIndex: Set<InjectorImpl> = new Set<InjectorImpl>();

  protected constructor(protected _parent?: T, keys: Array<any> = []) {
    this._providers = new ProviderList(keys);
  }

  /**
   * Get children
   */
  getChildren(): Array<InjectorImpl> {
    return this._children;
  }

  /**
   * Detach child from parent
   */
  detach(): void {
    if (isDefined(this._parent)) {
      this._parent.removeChild(this);
    }
    this._parent = undefined;
  }

  /**
   * Destroy injector to clean up references internally.
   *
   * Children are destroyed recursively first: a child scope only exists for the lifetime of its
   * parent, so leaving a live child behind would keep its providers and request state reachable
   * after the parent scope is gone.
   */
  destroy(): void {
    for (const child of this._children.slice()) {
      child.destroy();
    }
    this.detach();
    this._providers.clear();
    this._children = [];
    this._childrenIndex.clear();
  }

  /**
   * Check if provider exists in injector
   * @param key
   * @returns {boolean}
   */
  has(key: any): boolean {
    return this._providers.has(key);
  }

  /**
   * Get provider by key
   * @param provider
   * @param {IProvider} Class
   * @returns {any}
   */
  get(provider: any, Class?: IProvider): any {
    if (this.has(provider)) {
      return this._providers.get(provider);
    } else if (isDefined(this._parent)) {
      return this._parent.get(provider, Class);
    }
    if (isDefined(Class) && isDefined(provider)) {
      throw new Error([
        `No provider ${getProviderName(provider) ?? Class}`,
        `on class ${getProviderName(Class)}`,
        `on provider ${this._name}`
      ].join(" "));
    }
    throw new Error([
      `No provider ${getProviderName(provider) ?? Class}`,
      `on provider ${this._name}`
    ].join(" "));
  }

  /**
   * Set provider by key
   * @param key
   * @param {Object} value
   */
  set(key: any, value: Object): void {
    this._providers.set(key, value);
  }

  /**
   * Replace a provider that is already bound
   *
   * For boot code that republishes a value it built itself - `pipeAI` rebuilding the model registry
   * because the caller passed a different configuration. A provider that is declared twice by the
   * application still fails through `set`; this is the explicit way to say "this one is deliberate".
   *
   * @param key
   * @param {Object} value
   * @since 9.7.0
   */
  override(key: any, value: Object): void {
    this._providers.override(key, value);
  }

  /**
   * Remove a provider binding from this injector
   * @param key
   * @returns {boolean} true when a binding was removed
   */
  delete(key: any): boolean {
    return this._providers.delete(key);
  }

  /**
   * Local key/value bindings owned by this injector, parent bindings excluded
   */
  getLocalProviders(): Array<[any, any]> {
    return this._providers.entries();
  }

  /**
   * Get parent injector
   * @returns {InjectorImpl}
   */
  getParent(): T | undefined {
    return this._parent;
  }

  /**
   * Check if injector has child
   * @param {InjectorImpl} injector
   * @returns {boolean}
   */
  hasChild(injector: T): boolean {
    return this._childrenIndex.has(injector);
  }

  /**
   * Remove a registered child, used by detach
   * @param injector
   * @returns {boolean} true when the child was registered
   */
  removeChild(injector: InjectorImpl): boolean {
    if (!this._childrenIndex.has(injector)) {
      return false;
    }
    this._childrenIndex.delete(injector);
    const index = this._children.indexOf(injector);
    this._children.splice(index, 1);
    return true;
  }

  /**
   * Check if injector has parent
   * @returns {boolean}
   */
  setParent(injector: T): void {
    if (isTruthy(this._parent) && this._parent !== injector) {
      throw new Error(`Cannot redefine parent for injector: ${this._name}`);
    }
    this._parent = injector;
  }

  /**
   * Check if name is provided
   */
  hasName() {
    return isDefined(this._name);
  }

  /**
   * Set provider name
   * @param {IProvider} provider
   */
  setName(provider: IProvider): void {
    if (isUndefined(this._name)) {
      this._name = getProviderName(provider);
    } else {
      throw new Error(
        [
          `Cannot redefine injector name: ${this._name},`,
          `provider: ${getProviderName(provider)}`
        ].join(" ")
      );
    }
  }

  /**
   * Set set injector child
   *
   * Membership is checked against an index instead of scanning the children array, which made
   * adding n children O(n^2) on long lived lists such as one child injector per in flight
   * request.
   *
   * @param {InjectorImpl} injector
   */
  addChild(injector: T): this {
    if (this._childrenIndex.has(injector)) {
      return this;
    }
    injector.setParent(this);
    this._children.push(injector);
    this._childrenIndex.add(injector);
    return this;
  }

  /**
   * Get all siblings and child siblings by provider
   * @returns {boolean}
   */
  getInjectorsByProvider(provider: IProvider): Array<InjectorImpl> {
    let injectors: Array<InjectorImpl> = [];
    if (this.has(provider.provide)) {
      injectors.push(this);
    }
    if (isArray(this._children)) {
      this._children.forEach(
        child => {
          injectors = injectors.concat(child.getInjectorsByProvider(provider));
        }
      );
    }
    return injectors;
  }

  /**
   * Internal create
   * @param {IProvider} provider
   * @param {Array<IProvider>} providers
   * @returns {any}
   */
  abstract createAndResolve(provider: IProvider, providers: Array<IProvider>): any;

}
