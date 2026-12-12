import {IProvider} from "@typeix/di";
import {createClassDecorator, defineMetadata, getMetadata} from "@typeix/metadata";
import {addBootstrapContributors, IBootstrapContribution} from "@typeix/modules";
import {CachingConfig} from "../interfaces";
import {CacheHub} from "../hub";

/**
 * Metadata key of the declaration, read by `applyCaching` and by the contributor.
 */
export const CACHING_CONFIGURATION = "@typeix:caching:configuration";

/**
 * @since 9.7.0
 * @decorator
 * @function
 * @name CachingConfiguration
 *
 * @description
 * Declare stores, policies and namespace on the root module.
 *
 * Same tier as `@AIConfiguration`, `@StompConfiguration` and `@GraphQLConfiguration`: the package
 * takes its configuration from a decorator on the root module rather than from a pipe argument,
 * because there is no pipe here - this package is transport agnostic and is used by services and
 * repositories as much as by controllers.
 *
 * The decorator publishes `CacheHub` as a **shared provider** during the boot. Module injectors are
 * siblings under one shared injector, so a hub registered on the root module injector would be
 * invisible to a service in an imported module - and a cache that silently caches nothing in a
 * feature module is the worst possible outcome.
 *
 * The declaration is copied, so mutating the literal after decorating cannot change what the boot
 * reads.
 *
 * @param config stores, policies, namespace
 *
 * @example
 * \@CachingConfiguration({
 *   stores: {primary: {type: "memory"}},
 *   policies: {user: {store: "primary", ttl: 60}},
 *   namespace: () => process.env.APP_VERSION
 * })
 * \@RootModule({shared_providers: [], controllers: [UserController], providers: [UserService]})
 * class Application {}
 */
export function CachingConfiguration(config: CachingConfig = {}): ClassDecorator {
  if (config === null || typeof config !== "object") {
    throw new Error("@CachingConfiguration: configuration must be an object");
  }
  verifyConfiguration(config);
  const decorate = createClassDecorator(CachingConfiguration, config);
  return (target: Function): void => {
    decorate(target);
    const declared: CachingConfig = clone(config);
    defineMetadata(CACHING_CONFIGURATION, declared, target);
    addBootstrapContributors(target, {
      before: [(): IBootstrapContribution => {
        /**
         * The hub needs no graph, so it is built in `before-graph`: a service declared in a module
         * that is created later in the same boot can still inject it.
         */
        const hub: IProvider = {
          provide: CacheHub,
          useFactory: () => CacheHub.fromConfig(declared)
        };
        return {providers: [hub]};
      }]
    });
  };
}

/**
 * @since 9.7.0
 * @function
 * @name cachingConfigurationOf
 *
 * @description
 * The declaration on a class, `undefined` when it carries none.
 *
 * `getMetadata` is used rather than `getClassMetadata` because the latter throws for a class that
 * was never decorated, and this reader is also used to decide that.
 */
export function cachingConfigurationOf(target: Function): CachingConfig | undefined {
  return getMetadata(CACHING_CONFIGURATION, target);
}

/**
 * @since 9.7.0
 * @function
 * @name mergeCachingConfiguration
 *
 * @description
 * Merge an explicit object over the declaration, per key.
 *
 * `stores` and `policies` merge one level deep: overriding `policies.user.ttl` keeps the rest of
 * `user` and every other policy. That is what makes a test able to shorten one ttl without
 * redeclaring the application.
 */
export function mergeCachingConfiguration(
  declared: CachingConfig = {},
  explicit: CachingConfig = {}
): CachingConfig {
  return {
    ...declared,
    ...explicit,
    stores: {...(declared.stores ?? {}), ...(explicit.stores ?? {})},
    policies: {
      ...(declared.policies ?? {}),
      ...(explicit.policies ?? {})
    }
  };
}

/**
 * Refuse values that cannot work, at class definition
 */
function verifyConfiguration(config: CachingConfig): void {
  for (const [name, store] of Object.entries(config.stores ?? {})) {
    if (store.store !== undefined) {
      continue;
    }
    if (store.type !== undefined && store.type !== "memory" && store.type !== "redis") {
      throw new Error(
        `@CachingConfiguration: store "${name}" has type "${store.type}", expected memory or redis`
      );
    }
    if (store.type === "redis" && store.url === undefined) {
      throw new Error(
        `@CachingConfiguration: store "${name}" is redis without a url - ` +
        "pass {type: \"redis\", url} or {store: new RedisCacheStore(client)}"
      );
    }
  }
  for (const [name, policy] of Object.entries(config.policies ?? {})) {
    if (policy.ttl !== undefined && (!Number.isFinite(policy.ttl) || policy.ttl <= 0)) {
      throw new Error(
        `@CachingConfiguration: policy "${name}" has ttl ${policy.ttl}, expected a positive number of seconds`
      );
    }
    if (policy.jitter !== undefined && (policy.jitter < 0 || policy.jitter >= 1)) {
      throw new Error(
        `@CachingConfiguration: policy "${name}" has jitter ${policy.jitter}, expected [0, 1)`
      );
    }
    if (policy.store !== undefined && config.stores?.[policy.store] === undefined) {
      throw new Error(
        `@CachingConfiguration: policy "${name}" names store "${policy.store}", which is not declared`
      );
    }
  }
  if (config.defaultStore !== undefined && config.stores?.[config.defaultStore] === undefined) {
    throw new Error(
      `@CachingConfiguration: defaultStore "${config.defaultStore}" is not declared`
    );
  }
}

/**
 * A copy deep enough that a later mutation of the literal does not reach the boot
 */
function clone(config: CachingConfig): CachingConfig {
  return {
    ...config,
    stores: {...(config.stores ?? {})},
    policies: Object.fromEntries(
      Object.entries(config.policies ?? {}).map(([name, policy]) => [name, {...policy}])
    )
  };
}
