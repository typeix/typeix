import {
  isArray,
  isDefined,
  isFunction,
  isObject,
  isString
} from "@typeix/utils";
import {IProvider, MixedProvider} from "../interfaces";

/**
 * Get name of provider or class
 * @param Class
 * @returns {string}
 */
export function getProviderName(Class: any): string | null {
  if (isObject(Class) && (isFactoryProvider(Class) || isClassProvider(Class) || isValueProvider(Class))) {
    return getProviderName(Class.provide);
  } if (isFunction(Class)) {
    return !!Class.name ? Class.name : "Function";
  }
  return isString(Class) ? Class : null;
}


/**
 * Provides already present in source, used to dedupe without a nested scan
 * @param source
 */
function providesOf(source: Array<IProvider>): Set<any> {
  return new Set(source.map((item: IProvider) => item.provide));
}

/**
 * Merge providers, source will be shifted right, and target copied into source if element does not exist in source
 *
 * Uses a Set for the membership check: the previous `find` made both shift helpers O(n*m),
 * which is paid once per imported module during bootstrap.
 *
 * @param {Array<IProvider>} source
 * @param {Array<IProvider>} target
 * @returns {IProvider[]}
 */
export function shiftRight(source: Array<IProvider>, target: Array<IProvider>) {
  const present = providesOf(source);
  return target.filter((bI: IProvider) => !present.has(bI.provide)).concat(source);
}

/**
 * Merge providers, source will be shifted left, and target copied into source if element does not exist in source
 * @param {Array<IProvider>} source
 * @param {Array<IProvider>} target
 * @returns {IProvider[]}
 */
export function shiftLeft(source: Array<IProvider>, target: Array<IProvider>) {
  const present = providesOf(source);
  return source.concat(target.filter((bI: IProvider) => !present.has(bI.provide)));
}

/**
 * Verify provider
 * @param value
 * @returns {IProvider}
 */

// eslint-disable-next-line no-redeclare
export function verifyProvider(value: MixedProvider): IProvider {
  if (isFunction(value)) {
    return <IProvider>{
      provide: value,
      useClass: value
    };
  }
  return <IProvider>value;
}

/**
 * Verify providers
 * @param {Array<any>} providers
 * @returns {Array<IProvider>}
 */
export function verifyProviders(providers: Array<MixedProvider>): Array<IProvider> {
  return isArray(providers) ? providers.map(ProviderClass => verifyProvider(ProviderClass)) : [];
}

/**
 * Is factory provider
 * @param provider
 */
export function isFactoryProvider(provider: any): boolean {
  return isFunction(provider.useFactory);
}

/**
 * Is factory provider
 * @param provider
 */
export function isValueProvider(provider: any): boolean {
  return isDefined(provider.useValue);
}

/**
 * Is factory provider
 * @param provider
 */
export function isClassProvider(provider: any): boolean {
  return isFunction(provider.useClass);
}

/**
 * @since 1.0.0
 * @function
 * @name ProviderList
 *
 * @description
 * Provider list holder for easier debugging
 */
export class ProviderList {
  private providers = new Map();

  constructor(private keys: Array<any> = []) {
  }

  /**
   * Check if provider key is mutable
   * @param key
   * @returns {boolean}
   */
  isMutable(key: any): boolean {
    return this.keys.indexOf(key) > -1;
  }

  /**
   * Set provider by key
   * @param key
   * @param {Object} value
   */
  set(key: any, value: Object): void {
    if (!this.has(key) || this.isMutable(key)) {
      this.providers.set(key, value);
    } else {
      throw new TypeError(
        `${getProviderName(key)} is already defined in injector, value: ${value}`
      );
    }
  }

  /**
   * Replace a provider that is already bound, whatever its key
   *
   * `set` refuses to rebind on purpose: a provider is defined once, so a second definition is a
   * mistake and has to fail loudly. Boot code that must republish a value it built itself - a
   * transport replacing a service because the caller passed a different configuration - has no
   * other way to do it, and this is the method that says so out loud.
   *
   * @param key
   * @param {Object} value
   * @since 9.7.0
   */
  override(key: any, value: Object): void {
    this.providers.set(key, value);
  }

  /**
   * Get provider
   * @param key
   * @returns {any}
   */
  get(key: any): any {
    return this.providers.get(key);
  }

  /**
   * Remove a provider binding
   * @param key
   * @returns {boolean} true when a binding was removed
   */
  delete(key: any): boolean {
    return this.providers.delete(key);
  }

  /**
   * List the local key/value bindings of this provider list
   * @returns {Array<[any, any]>}
   */
  entries(): Array<[any, any]> {
    return Array.from(this.providers.entries());
  }

  /**
   * Clear provider list
   */
  clear() {
    this.providers.clear();
  }

  /**
   * Check if provider exist in list
   * @param key
   * @returns {boolean}
   */
  has(key: any): boolean {
    return this.providers.has(key);
  }
}
