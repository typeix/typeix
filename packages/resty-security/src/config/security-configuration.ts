import {createClassDecorator, getClassMetadata} from "@typeix/metadata";
import {addBootstrapContributors, IBootstrapContribution, IBootstrapContext, Module as TypeixModule} from "@typeix/modules";
import {Router} from "@typeix/resty";
import {Injector, IProvider} from "@typeix/di";
import {GuardBuilder, buildGuards} from "../guard/builder";
import {GuardChain, SecurityOptions} from "../guard/chain";
import {DefaultAuthenticator} from "../identity/checkers";
import {Identity} from "../identity/model";
import {CorsConfig} from "../http/cors";
import {CsrfConfig} from "../http/csrf";
import {CorsPreflightRule, answerPreflight} from "../http/preflight";

/**
 * @since 9.1.0
 * @type
 * @name AuthenticatorSource
 *
 * @description
 * How the authenticator is supplied.
 *
 * - a provider: `{provide, useFactory}`, `{provide, useValue}` or `{provide, useClass}`
 * - a factory: `(deps...) => new DefaultAuthenticator(...)`, resolved by the injector
 *
 * Both forms are declared, never pre-resolved: the injector owns the instance, which is what lets
 * the authenticator depend on application services and be shared with the rest of the application.
 * The idiomatic provider is `{provide: DefaultAuthenticator, useFactory: () => new
 * DefaultAuthenticator()}`.
 */
export type AuthenticatorSource =
  | IProvider
  | ((...dependencies: Array<any>) => DefaultAuthenticator);

/**
 * @since 9.1.0
 * @interface
 * @name SecurityConfig
 *
 * @description
 * What `@SecurityConfiguration` accepts
 */
export interface SecurityConfig {
  /** rule list, first match wins, unmatched is denied */
  guards: (builder: GuardBuilder) => void;
  /**
   * Credential resolution. Omit it and every caller is a guest.
   *
   * A provider or a factory, never a pre-resolved instance: the injector owns the authenticator,
   * which is what lets it depend on application services and be shared with the rest of the
   * application. A ready-made authenticator is `{provide: DefaultAuthenticator, useFactory: () => instance}`.
   */
  authenticator?: AuthenticatorSource;
  /**
   * Dependencies passed to the factory, in order. Optional: when the services are already
   * declared in `@RootModule({shared_providers})` they are taken from the shared injector, in
   * declaration order. Use this option to pick a different order or a token that is not shared.
   */
  providers?: Array<IProvider | Function>;
  /**
   * Cross-origin policy, applied to every route including `/docs` and `/graphql`.
   *
   * Also answers the preflight: a `CorsPreflightRule` is registered on the router, because an
   * `OPTIONS` request would otherwise 404 before any interceptor runs.
   */
  cors?: CorsConfig;
  /** CSRF policy; opt in, since a token needs a cookie to live in */
  csrf?: CsrfConfig;
  /** header carrying the bearer token, defaults to `authorization` */
  tokenHeader?: string;
  /** prefix inside the token header, defaults to `Bearer ` */
  tokenPrefix?: string;
  /** message returned on 401 */
  challengeMessage?: string;
  /** message returned on 403 */
  denialMessage?: string;
  /** build the guest identity, e.g. to attach attributes for open routes */
  guestFactory?: (request: any) => Identity;
}

/**
 * @since 9.1.0
 * Builds the chain once the injector exists, which is what lets the authenticator depend on
 * application services.
 */
export type SecurityProviderFactory = (injector: any, sharedTokens?: Array<any>) => GuardChain;

function isProviderLike(value: any): value is IProvider {
  return value !== null && typeof value === "object" && typeof value.provide !== "undefined";
}

/**
 * Options that do not depend on the authenticator, so the chain can be built either eagerly or by
 * a factory
 * @param config
 */
function optionsOf(config: SecurityConfig): Omit<SecurityOptions, "authenticator"> {
  return {
    guards: buildGuards(config.guards),
    tokenHeader: config.tokenHeader,
    tokenPrefix: config.tokenPrefix,
    challengeMessage: config.challengeMessage,
    denialMessage: config.denialMessage,
    cors: config.cors,
    csrf: config.csrf,
    guestFactory: config.guestFactory
  };
}

/**
 * Register the preflight rule when a CORS policy is declared.
 *
 * The guard chain covers every route but never sees an `OPTIONS` request: the router matches the
 * method strictly, so a preflight against a `GET` route finds no rule and throws a 404 before any
 * interceptor runs. The rule goes into the router's `OPTIONS` bucket, which runs before that.
 *
 * `@SecurityConfiguration` runs its interceptor factory before `pipeServer` registers controller
 * routes, so this rule is matched **before** an application's own `@OPTIONS` handler. That is why
 * the rule claims a request only when it is a real preflight: a plain `OPTIONS` still reaches the
 * application's handler.
 *
 * @param injector module injector, which holds the `Router`
 * @param cors the policy
 */
function registerPreflight(injector: any, cors: CorsConfig | undefined): void {
  if (cors === undefined) {
    return;
  }
  /**
   * Probed with `get`, not `has`: `Router` is registered on the shared injector, and `has` only
   * looks at the current one while `get` walks up to the parent.
   */
  const router = resolveRouter(injector);
  if (router === undefined) {
    return;
  }
  router.addRule(CorsPreflightRule, {
    /** no route claims an `OPTIONS` path; the rule decides whether it is a preflight */
    path: "*",
    method: "OPTIONS",
    handler: (handlerInjector: any) => answerPreflight(handlerInjector, cors),
    injector: new Injector()
  });
}

/**
 * The `Router` of this application, when the injector can reach it.
 * @param injector module injector
 */
function resolveRouter(injector: any): Router | undefined {
  try {
    return injector.get(Router) as Router;
  } catch {
    return undefined;
  }
}

/**
 * @since 9.1.0
 * Build the interceptor instance directly, with an authenticator the caller already owns.
 *
 * The declarative forms - a provider or a factory - need the injector and go through
 * {@link createSecurityProviders} / `@SecurityConfiguration` instead.
 *
 * @param config
 * @param authenticator the instance to consult, or omit it and every caller is a guest
 */
export function createGuardChain(config: SecurityConfig, authenticator?: DefaultAuthenticator): GuardChain {
  return new GuardChain({...optionsOf(config), authenticator});
}

/**
 * `DefaultAuthenticator` takes a collection of checkers and the injector resolves every
 * constructor parameter as a provider, so `useClass` fails with "No provider Array". A zero-arg
 * factory builds the same instance without asking the injector for the collection; `add()` then
 * registers checkers on it.
 * @param provider
 */
function asProvider(provider: IProvider | Function): IProvider {
  if (provider === DefaultAuthenticator) {
    return {provide: DefaultAuthenticator, useFactory: () => new DefaultAuthenticator()};
  }
  return typeof provider === "function" ? {provide: provider, useClass: provider} : provider;
}

/**
 * Normalize the declared providers, accepting bare classes
 * @param providers
 */
function verifyProviderList(providers?: Array<IProvider | Function>): Array<IProvider> {
  if (providers === undefined) {
    return [];
  }
  return providers.map(asProvider);
}

/**
 * Read the module metadata defensively: `@SecurityConfiguration` may be applied to a class that is
 * not a root module - a test double, or a decorator order mistake - and `getClassMetadata` throws
 * when the class carries no module metadata.
 * @param target
 */
function sharedProvidersOf(target: Function): Array<IProvider | Function> | undefined {
  try {
    return getClassMetadata(TypeixModule, target)?.args?.shared_providers;
  } catch {
    return undefined;
  }
}

/**
 * The root module's `shared_providers`, normalized in place.
 *
 * `@SecurityConfiguration` is applied after `@RootModule` (an outermost decorator runs last), and
 * the provider list it reads is the live array `pipeServer` later resolves. That is the hook which
 * makes `shared_providers: [UsersStore, DefaultAuthenticator]` work: the bare class is replaced by
 * a zero-arg factory before the injector looks at the class.
 *
 * Only the **bare class** form is touched, plus the redundant `{provide, useClass}` spelling of it.
 * A provider the application wrote itself keeps working - its token, its `useFactory` and its own
 * dependencies are none of this package's business.
 *
 * @param target root module
 * @returns provider tokens in declaration order
 */
function rewriteSharedProviders(target: Function): Array<any> {
  const shared = sharedProvidersOf(target);
  if (!Array.isArray(shared)) {
    return [];
  }
  for (let index = 0; index < shared.length; index++) {
    const entry: any = shared[index];
    const isBareClass = entry === DefaultAuthenticator;
    const isRedundantClassProvider = isProviderLike(entry) &&
      entry.provide === DefaultAuthenticator &&
      entry.useClass === DefaultAuthenticator &&
      typeof entry.useFactory !== "function" &&
      typeof entry.useValue === "undefined";
    if (isBareClass || isRedundantClassProvider) {
      shared[index] = asProvider(DefaultAuthenticator);
    }
  }
  return shared.map(provider => typeof provider === "function" ? provider : provider.provide);
}

/**
 * Resolve the factory arguments.
 *
 * When `providers` is not declared, the services come from the shared injector in the order they
 * are declared in `@RootModule({shared_providers})`, which is what makes
 * `(store: UsersStore, authenticator: DefaultAuthenticator) => ...` work without repeating the
 * list. A factory that declares more parameters than the module shares is a configuration mistake
 * and fails at boot rather than passing `undefined` into a checker.
 *
 * @param injector
 * @param tokens shared provider tokens, in declaration order
 * @param factory
 */
function resolveArguments(injector: any, tokens: Array<any>, factory: Function): Array<any> {
  if (factory.length === 0) {
    return [];
  }
  if (tokens.length < factory.length) {
    throw new Error([
      `@SecurityConfiguration: the authenticator factory declares ${factory.length} dependencies,`,
      `but only ${tokens.length} provider(s) are available -`,
      "declare them in @RootModule({shared_providers}) or in @SecurityConfiguration({providers})"
    ].join(" "));
  }
  return tokens.slice(0, factory.length).map(token => injector.get(token));
}

/**
 * `has` only looks at the current injector, while `get` walks up to the parent, so a provider
 * registered on the root or shared injector has to be probed with `get`.
 * @param injector
 * @param token
 * @returns the resolved value, or `undefined` when nothing is registered under the token
 */
function resolveIfRegistered(injector: any, token: any): any {
  try {
    return injector.get(token);
  } catch {
    return undefined;
  }
}

/**
 * Materialize a provider without going through `createAndResolve`.
 *
 * That method is asynchronous on the default injector, and an interceptor factory cannot await -
 * only the synchronous injector returns the instance eagerly. Building the value here keeps the
 * boot path synchronous for all three provider forms.
 *
 * @param provider
 * @param injector used to resolve `useFactory` dependencies when the provider declares `providers`
 */
function materialize(provider: IProvider, injector: any): any {
  if (typeof provider.useValue !== "undefined") {
    return provider.useValue;
  }
  if (typeof provider.useFactory === "function") {
    const declared = verifyProviderList(provider.providers as Array<IProvider | Function>);
    return provider.useFactory(...declared.map(item => injector.get(item.provide)));
  }
  /**
   * `useClass` for a class with constructor dependencies has to be a `useFactory`: the injector
   * would resolve it, but only asynchronously. A zero-arg constructor - which
   * `DefaultAuthenticator` is normalized to earlier - is built directly.
   */
  return Reflect.construct(provider.useClass as Function, []);
}

/**
 * @since 9.1.0
 * @function
 * @name createSecurityProviders
 *
 * @description
 * Build the chain for a configuration.
 *
 * Returns a function that the root module calls with its injector and the shared provider tokens,
 * because both accepted forms are declarative: the injector builds the authenticator, either from
 * the provider or by resolving the factory's arguments.
 *
 * A plain object is returned rather than a provider because resty applies an interceptor with
 * `Reflect.get(instance, "invoke").apply(...)` - a `useFactory` provider that resolves to the chain
 * would still work, but an *authenticator* provider placed in the interceptor list would not, and
 * mixing the two lists is how that mistake happens.
 *
 * @param config
 * @param sharedTokens provider tokens declared by the root module, used when `providers` is absent
 * @returns the chain, or a builder that takes the injector
 */
export function createSecurityProviders(
  config: SecurityConfig,
  sharedTokens: Array<any> = []
): GuardChain | SecurityProviderFactory {
  const options = optionsOf(config);
  const source = config.authenticator;
  if (source === undefined) {
    /**
     * A guest-only configuration still needs an injector when CORS is declared, because the
     * preflight rule has to be registered on the router at boot. Without CORS the chain is built
     * eagerly, as before.
     */
    if (options.cors === undefined) {
      return new GuardChain({...options});
    }
    return (injector: any): GuardChain => {
      registerPreflight(injector, options.cors);
      return new GuardChain({...options});
    };
  }
  if (isProviderLike(source)) {
    /**
     * An authenticator the application already registered - in `@RootModule({shared_providers})`,
     * for instance - is **reused**, so the chain and the rest of the application share one instance
     * instead of two. Otherwise the provider is materialized here and stored under its own token,
     * which is also what makes `@Inject(DefaultAuthenticator)` resolve.
     */
    const provider = asProvider(source);
    return (injector: any): GuardChain => {
      const registered = resolveIfRegistered(injector, provider.provide);
      const authenticator = registered === undefined ? materialize(provider, injector) : registered;
      if (registered === undefined) {
        injector.set(provider.provide, authenticator);
      }
      return new GuardChain({...options, authenticator});
    };
  }
  if (typeof source !== "function") {
    throw new Error([
      "@SecurityConfiguration: authenticator must be a provider or a factory -",
      "use {provide: DefaultAuthenticator, useFactory: () => instance}"
    ].join(" "));
  }
  const factory = source;
  const declared = verifyProviderList(config.providers);
  return (injector: any, tokens: Array<any> = sharedTokens): GuardChain => {
    /**
     * Dependencies first, in declaration order. A token the application already registered - in
     * `@RootModule({shared_providers})`, for instance - is **reused**, not registered again:
     * `createAndResolve` on an existing token throws "already defined in injector", and a second
     * instance would mean the factory builds the authenticator from a different store than the rest
     * of the application.
     */
    for (const provider of declared) {
      if (!injector.has(provider.provide) && resolveIfRegistered(injector, provider.provide) === undefined) {
        injector.createAndResolve(provider, []);
      }
    }
    const dependencies = declared.length > 0 ?
      declared.map(provider => injector.get(provider.provide)) :
      resolveArguments(injector, tokens, factory);
    const authenticator = factory(...dependencies);
    /**
     * Registered under its own token too, so application code can reach it with
     * `@Inject(DefaultAuthenticator)`. When the injector already owns this very instance the write
     * is skipped; when the factory returned another one the injector is pointed at the instance the
     * chain actually uses.
     */
    if (!injector.has(DefaultAuthenticator) || injector.get(DefaultAuthenticator) !== authenticator) {
      injector.set(DefaultAuthenticator, authenticator);
    }
    registerPreflight(injector, options.cors);
    return new GuardChain({...options, authenticator});
  };
}

/**
 * @since 9.1.0
 * Declare identity and access rules for the application.
 *
 * Applied to the root module next to `@RootModule`. `pipeServer(server, Application)` takes no
 * configuration, so the decorator publishes the chain through metadata that `pipeServer` reads
 * and merges into `ServerConfig.interceptors`. The result is a single chain covering every
 * route, including `/docs` and `/graphql`.
 *
 * The rule list is built and parsed here, at class definition time, so an invalid rule fails at
 * boot instead of at request time. The authenticator is built by the injector at boot, so it may
 * depend on application services declared in `@RootModule({shared_providers})`.
 *
 * @decorator
 * @function
 * @name SecurityConfiguration
 *
 * @param {SecurityConfig} config
 * @returns {ClassDecorator}
 *
 * @example
 * \@SecurityConfiguration({
 *   guards: guards => guards
 *     .match("/health", "allow()")
 *     .anyRequest("identified()")
 * })
 * \@RootModule({shared_providers: [], controllers: [ArticlesController]})
 * class Application {}
 *
 * @example
 * // the injector builds the authenticator; the factory only registers checkers on it
 * \@SecurityConfiguration({
 *   authenticator: (store: UsersStore, authenticator: DefaultAuthenticator) => authenticator
 *     .add(new JwtTokenChecker(new JwtVerifier({algorithms: ["HS256"], secret})))
 *     .add(new LoginChecker(store, new ScryptPasswordHasher())),
 *   guards: guards => guards.anyRequest("identified()")
 * })
 * \@RootModule({shared_providers: [UsersStore, DefaultAuthenticator], controllers: [ArticlesController]})
 * class Application {}
 */
export function SecurityConfiguration(config: SecurityConfig): ClassDecorator {
  if (typeof config?.guards !== "function") {
    throw new Error("@SecurityConfiguration: guards is required");
  }
  /**
   * A wildcard plus credentials means "any site may send cookies with its request", which is
   * almost never intended and cannot be answered literally: a browser refuses
   * `Access-Control-Allow-Origin: *` on a credentialed request.
   */
  if (config.cors?.origins === "*" && config.cors.credentials === true) {
    throw new Error(
      "@SecurityConfiguration: cors origins must be an explicit list when credentials is true"
    );
  }
  const decorate = createClassDecorator(SecurityConfiguration, config);
  const built = createSecurityProviders(config);
  return (target: Function): void => {
    decorate(target);
    /**
     * No separate metadata write for the authenticator: `decorate` already stores the whole config,
     * and writing an optional value directly produced an `undefined` record for a guest-only
     * configuration, which broke metadata discovery for the class.
     */
    const sharedTokens = rewriteSharedProviders(target);
    /**
     * Published as an `after-graph` bootstrap contribution: the graph exists by then, so the
     * authenticator can depend on application services and the chain can be installed on the
     * server through `ServerConfig.interceptors`. `@typeix/modules` carries the entry, it does not
     * interpret it - `pipeServer` reads it into the interceptor list.
     *
     * A chain that needs no injector - a guest-only configuration without CORS - is contributed in
     * the same phase: one channel, one moment, no metadata key of this package's own.
     */
    const contributor = typeof built === "function"
      ? (context: IBootstrapContext): IBootstrapContribution => ({
        interceptors: [{provide: GuardChain, useValue: built(context.injector, sharedTokens)}]
      })
      : (): IBootstrapContribution => ({
        interceptors: [{provide: GuardChain, useValue: built}]
      });
    addBootstrapContributors(target, {after: [contributor]});
  };
}
