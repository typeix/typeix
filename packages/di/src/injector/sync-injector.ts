import {IProvider, MixedProvider} from "../interfaces";
import {
  isClassProvider,
  isFactoryProvider,
  isValueProvider,
  verifyProvider,
  verifyProviders,
  createInterceptors
} from "../helpers";
import {getAllMetadataForTarget, getMetadataVersion, IMetadata} from "@typeix/metadata";
import {isArray, isDefined, isFunction, isUndefined} from "@typeix/utils";
import {Inject, CreateProvider, AfterConstruct} from "../decorators";
import {AbstractInjector} from "./abstract-injector";
import {Injector} from "./injector";

/**
 * Main injector logic
 */
export class SyncInjector extends AbstractInjector<SyncInjector> {
  /**
   * Resolved constructor and method providers per class, validated against the metadata
   * revision.
   *
   * A WeakMap keyed by the class keeps dynamic classes collectable, and the revision check
   * makes a decorator applied after the first resolution visible instead of being served
   * stale forever.
   */
  static readonly __actionParams__ = new WeakMap<Function, {epoch: number; methods: Map<string, Array<IProvider>>}>();
  /**
   * Metadata cache keyed by class, validated against the metadata revision.
   *
   * A WeakMap keyed by the class (not by the provider token, which can be a string alias)
   * keeps dynamic classes collectable, and the revision check makes a class decorated
   * after its first scan visible again instead of serving stale records forever.
   */
  static readonly __metadataCache__ = new WeakMap<Function, {epoch: number; records: Array<IMetadata>}>();
  static readonly __interceptors__: Set<Function> = new Set<Function>();
  /**
   * Create instance of Injector
   * @param {Injector} _parent
   * @param {Array<any>} keys
   */
  constructor(_parent?: SyncInjector, keys: Array<any> = []) {
    super(_parent, keys);
    this.set(Injector, this);
  }

  /**
   * designParamComparator
   * @param item
   * @param propertyKey
   */
  static designParamComparator(item, propertyKey = "constructor") {
    return item.metadataKey === "design:paramtypes" && item.propertyKey === propertyKey;
  }

  /**
   * parameterComparator
   * @param item
   * @param propertyKey
   */
  static parameterComparator(item, propertyKey = "constructor") {
    return item.type === "parameter" && item.propertyKey === propertyKey;
  }

  /**
   * Return constructor providers
   * @param {IProvider} provider
   * @param {string} propertyKey
   * @returns {Array<IProvider>}
   */
  static getProviders(provider: IProvider, propertyKey = "constructor"): Array<IProvider> {
    if (!isClassProvider(provider)) {
      return [];
    }
    const Class = provider.useClass;
    if (!isFunction(Class)) {
      return [];
    }
    const epoch = getMetadataVersion();
    const cached = SyncInjector.__actionParams__.get(Class);
    if (cached !== undefined && cached.epoch === epoch) {
      const cachedProviders = cached.methods.get(propertyKey);
      if (cachedProviders !== undefined) {
        return cachedProviders;
      }
    }
    const metadata = SyncInjector.getAllMetadataForTarget(provider);
    /**
     * The design:paramtypes array belongs to reflect-metadata and is shared by every reader
     * of the class, including resty-ws and the openapi/graphql generators. Splicing it would
     * rewrite the declared types with inject tokens, so the resolved list is built by copy.
     */
    const declared = metadata.find(item => SyncInjector.designParamComparator(item, propertyKey))?.args;
    const paramTypes = isArray(declared) ? declared.slice() : [];
    metadata
      .filter(item => SyncInjector.parameterComparator(item, propertyKey))
      .forEach(item => {
        if (item.paramIndex === undefined) {
          return;
        }
        paramTypes.splice(
          item.paramIndex,
          1,
          isDefined(item.args.token) ? item.args.token : item.designType
        );
      });
    const providers = verifyProviders(paramTypes);
    SyncInjector.__actionParams__.set(Class, {
      epoch,
      methods: (isDefined(cached) && cached.epoch === epoch ? cached.methods : new Map()).set(propertyKey, providers)
    });
    return providers;
  }

  /**
   * Get Metadata for class provider
   * @param provider
   */
  static getAllMetadataForTarget(provider: IProvider): Array<IMetadata> {
    const Class = provider.useClass;
    if (!isFunction(Class)) {
      /** a token or value provider has no class metadata, never hand a primitive to the scanner */
      return [];
    }
    const epoch = getMetadataVersion();
    const cached = SyncInjector.__metadataCache__.get(Class);
    if (cached !== undefined && cached.epoch === epoch) {
      return cached.records;
    }
    const records = getAllMetadataForTarget(Class);
    SyncInjector.__metadataCache__.set(Class, {epoch, records});
    return records;
  }

  /**
   * Create and resolve child
   * @param {Injector} parent
   * @param {MixedProvider} Class
   * @param {Array<MixedProvider>} providers
   * @returns {Injector}
   */
  static createAndResolveChild(parent: SyncInjector, Class: MixedProvider, providers: Array<MixedProvider>): SyncInjector {
    let child = new SyncInjector(parent);
    let provider = verifyProvider(Class);
    child.setName(provider);
    parent.addChild(child);
    child.createAndResolve(provider, verifyProviders(providers));
    return child;
  }

  /**
   * Create and resolve provider
   * @param {MixedProvider} Class
   * @param {Array<MixedProvider>} providers
   * @returns {Injector}
   */
  static createAndResolve(Class: MixedProvider, providers: Array<MixedProvider>): SyncInjector {
    let injector = new SyncInjector();
    let provider = verifyProvider(Class);
    injector.setName(provider);
    injector.createAndResolve(provider, verifyProviders(providers));
    return injector;
  }

  /**
   * Internal create
   * @param {IProvider} provider
   * @param {Array<IProvider>} providers
   * @returns {any}
   */
  createAndResolve(provider: IProvider, providers: Array<IProvider>): any {
    // create providers passed directly to injector first
    for (let item of providers) {
      this.createAndResolve(item, SyncInjector.getProviders(item));
    }
    // If provider is already resolved return resolved one
    if (this.has(provider.provide)) {
      return this.get(provider.provide, provider.useValue || provider.useClass || provider.useFactory);
    } else if (isValueProvider(provider)) { // check if is use value type
      this.set(provider.provide, provider.useValue);
      return this.get(provider.provide);
      // if it's factory invoke it and set invoked factory as value
    } else if (isFactoryProvider(provider)) {
      return this.createFactory(provider);
    }
    return this.createInstance(provider);
  }

  /**
   * Create Factory Provider
   * @param provider
   * @private
   */
  private createFactory(provider: IProvider): any {
    // providers on provider
    if (isArray(provider.providers)) {
      for (let item of verifyProviders(provider.providers)) {
        this.createAndResolve(item, SyncInjector.getProviders(item));
      }
    }
    this.set(
      provider.provide,
      (provider.useFactory as Function).apply(
        null,
        isArray(provider.providers) ? verifyProviders(provider.providers).map(item => this.get(item.provide)) : []
      )
    );
    return this.get(provider.provide);
  }

  /**
   * Create instance from class provider
   * @param provider
   * @private any
   */
  private createInstance(provider: IProvider): any {
    // special case when object needs to be created by injector and inject providers at the same time
    if (isArray(provider.providers)) {
      for (let item of verifyProviders(provider.providers)) {
        this.createAndResolve(item, SyncInjector.getProviders(item));
      }
    }
    // get providers for constructor
    const args = SyncInjector.getProviders(provider);
    // create instance
    const instance: any = Reflect.construct(
      provider.useClass as Function,
      isArray(args) ? args.map(item => this.get(isDefined(item.provide) ? item.provide : item, item)) : []
    );
    // set inject providers on instance
    const metadata = SyncInjector.getAllMetadataForTarget(provider);
    const decorators: Array<Function> = [Inject, CreateProvider];
    const properties = metadata.filter(item =>
      item.type === "property" && item.decorator !== undefined && decorators.includes(item.decorator)
    );
    for (const item of properties) {
      const token = isUndefined(item.args.token) ? item.designType : item.args.token;
      const isMutable = item.args.isMutable;
      const propertyKey = item.propertyKey as string | symbol;
      const value = item.decorator === CreateProvider && !this.has(token) ? this.createAndResolve(token, []) : this.get(token, provider);
      Reflect.defineProperty(instance, propertyKey, {
        value,
        writable: isMutable
      });
    }
    // set provider and value
    this.set(provider.provide, instance);
    try {
      // prepare interceptors
      createInterceptors(provider, this);
      // create interceptors
      // invoke after construct
      let key = metadata.find(item => item.decorator === AfterConstruct)?.propertyKey ?? "afterConstruct";
      if (isFunction(instance[key])) {
        instance[key].call(instance);
      }
      return instance;
    } catch (error) {
      /**
       * A failed initialisation must not leave the half-constructed instance bound: a later
       * resolve would otherwise return it instead of retrying or failing.
       */
      this.delete(provider.provide);
      throw error;
    }
  }
}
