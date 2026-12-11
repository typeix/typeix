import {IProvider} from "@typeix/di";
import {defineMetadata, getMetadata} from "@typeix/metadata";
import {isArray} from "@typeix/utils";
import {walkModuleGraph} from "./module-graph";

/**
 * @since 9.7.0
 * @const
 * @name BOOTSTRAP_CONTRIBUTORS
 *
 * @description
 * Metadata key under which a module declares its bootstrap contributors.
 *
 * A package writes here from its own decorator, the way `@SecurityConfiguration` used to write
 * `@typeix:applicationInterceptorFactories` on `@typeix/resty`: the package owns the declaration, the
 * graph owns the moment it runs.
 */
export const BOOTSTRAP_CONTRIBUTORS = "@typeix:bootstrapContributors";

/**
 * @since 9.7.0
 * @type
 * @name BootstrapPhase
 *
 * @description
 * When a contributor runs.
 *
 * `before-graph` runs after the declared shared providers are built and before any module injector
 * exists: what it returns can only depend on configuration, not on application providers.
 *
 * `after-graph` runs once the whole import graph is built: what it returns may inspect the module
 * injector - scan controllers and toolsets, read what the application declared - and publish the
 * result on the shared injector, where every module sees it.
 */
export type BootstrapPhase = "before-graph" | "after-graph";

/**
 * @since 9.7.0
 * @interface
 * @name IBootstrapContext
 *
 * @description
 * What a contributor receives.
 */
export interface IBootstrapContext {
  /** the phase being run */
  phase: BootstrapPhase;
  /** the injector every module injector descends from - the only place a value is visible everywhere */
  shared: any;
  /** true when the application booted with `SyncModuleInjector` */
  isSync: boolean;
  /** the root module class */
  rootClass?: Function;
  /**
   * Opaque configuration handed in by the transport that builds the graph - `@typeix/resty` passes
   * its `ServerConfig`. `@typeix/modules` never reads it.
   */
  config?: unknown;
  /** the module injector, `undefined` in the `before-graph` phase */
  moduleInjector?: any;
  /** the root module injector, `undefined` in the `before-graph` phase */
  injector?: any;
}

/**
 * @since 9.7.0
 * @interface
 * @name IBootstrapContribution
 *
 * @description
 * What a contributor may return, besides a bare provider array.
 */
export interface IBootstrapContribution {
  /** providers built on the shared injector */
  providers?: Array<Function | IProvider>;
  /**
   * Entries a transport consumes. `@typeix/modules` only carries them, it does not interpret them:
   * `@typeix/resty` reads this list into `ServerConfig.interceptors`, which is how a package installs
   * an application wide interceptor built from the graph.
   */
  interceptors?: Array<any>;
}

/**
 * @since 9.7.0
 * @type
 * @name BootstrapContribution
 *
 * @description
 * A bare provider array, or the object form when the contribution carries interceptors too.
 */
export type BootstrapContribution = Array<Function | IProvider> | IBootstrapContribution;

/**
 * @since 9.7.0
 * @type
 * @name BootstrapContributor
 *
 * @description
 * A function called once per phase.
 *
 * Returning nothing is allowed: a contributor may publish by writing to `context.shared` itself,
 * though returning providers is the shape the framework can report on.
 */
export type BootstrapContributor = (
  context: IBootstrapContext
) => BootstrapContribution | Promise<BootstrapContribution> | void;

/**
 * @since 9.7.0
 * @interface
 * @name IBootstrapContributorList
 *
 * @description
 * Contributors of a module, split by phase.
 */
export interface IBootstrapContributorList {
  before?: Array<BootstrapContributor>;
  after?: Array<BootstrapContributor>;
}

/**
 * @since 9.7.0
 * @interface
 * @name IModuleInjectorOptions
 *
 * @description
 * Options of `ModuleInjector.createAndResolve`.
 */
export interface IModuleInjectorOptions {
  /** opaque configuration handed to bootstrap contributors */
  config?: unknown;
}

/**
 * @since 9.7.0
 * @function
 * @name addBootstrapContributors
 *
 * @description
 * Declare the bootstrap contributors of a module.
 *
 * Called by a decorator, from the package that owns the feature - a decorator applied twice
 * accumulates, it does not replace.
 *
 * @param target the module class
 * @param contributions the contributors, by phase
 */
export function addBootstrapContributors(target: Function, contributions: IBootstrapContributorList): void {
  const declared: IBootstrapContributorList = getMetadata(BOOTSTRAP_CONTRIBUTORS, target) ?? {};
  defineMetadata(BOOTSTRAP_CONTRIBUTORS, {
    before: [...(isArray(declared.before) ? declared.before : []), ...(contributions.before ?? [])],
    after: [...(isArray(declared.after) ? declared.after : []), ...(contributions.after ?? [])]
  }, target);
}

/**
 * @since 9.7.0
 * @function
 * @name getBootstrapContributors
 *
 * @description
 * The contributors one class declared for a phase.
 *
 * @param target the module class
 * @param phase the phase to read
 */
export function getBootstrapContributors(target: Function, phase: BootstrapPhase): Array<BootstrapContributor> {
  const declared: IBootstrapContributorList = getMetadata(BOOTSTRAP_CONTRIBUTORS, target) ?? {};
  const list = phase === "before-graph" ? declared.before : declared.after;
  return isArray(list) ? list.slice() : [];
}

/**
 * @since 9.7.0
 * @function
 * @name collectBootstrapContributors
 *
 * @description
 * Every contributor the graph declared for a phase, dependencies first.
 *
 * Dependencies first is what makes an override possible: a token contributed by an imported module
 * is installed before the one contributed by the module importing it, so the application - the last
 * module visited - ends up owning the binding.
 *
 * @param Class root module class
 * @param phase the phase to collect for
 */
export function collectBootstrapContributors(Class: Function, phase: BootstrapPhase): Array<BootstrapContributor> {
  const contributors: Array<BootstrapContributor> = [];
  walkModuleGraph(Class, moduleClass => {
    contributors.push(...getBootstrapContributors(moduleClass, phase));
  });
  return contributors;
}

/**
 * @since 9.7.0
 * @function
 * @name providersOf
 *
 * @description
 * The providers of a contribution, whichever form it used.
 *
 * @param contribution what a contributor returned
 */
export function providersOf(contribution: any): Array<Function | IProvider> {
  if (contribution === undefined || contribution === null) {
    return [];
  }
  return isArray(contribution) ? contribution : ((contribution as IBootstrapContribution).providers ?? []);
}

/**
 * @since 9.7.0
 * @function
 * @name interceptorsOf
 *
 * @description
 * The interceptors of a contribution, empty for the bare provider array form.
 *
 * @param contribution what a contributor returned
 */
export function interceptorsOf(contribution: any): Array<any> {
  if (contribution === undefined || contribution === null || isArray(contribution)) {
    return [];
  }
  return (contribution as IBootstrapContribution).interceptors ?? [];
}

/**
 * @since 9.7.0
 * @function
 * @name isThenable
 *
 * @description
 * Would awaiting this value do anything?
 *
 * The synchronous module injector has no way to await a contribution, and silently storing a
 * `Promise` is worse than refusing the boot, so it asks this question instead.
 *
 * @param value the contribution
 */
export function isThenable(value: any): boolean {
  return value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof value.then === "function";
}
