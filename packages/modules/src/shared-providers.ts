import {getProviderName, IProvider, verifyProvider} from "@typeix/di";
import {walkModuleGraph} from "./module-graph";

/**
 * @since 9.7.0
 * @function
 * @name collectSharedProviders
 *
 * @description
 * Collect the `shared_providers` declared anywhere in an import graph.
 *
 * Any module may declare a shared provider: importing the module is enough for the provider to be
 * built on the shared injector, where every module injector resolves it. The root module is no
 * longer the only place that can publish something globally.
 *
 * Order is dependencies first - the same order `walkModuleGraph` uses - which matters because each
 * entry is resolved with no dependency list of its own: a shared provider may inject a shared
 * provider declared in a module it imports.
 *
 * Two modules declaring the **same** token fail the boot, naming both modules: a duplicate global
 * binding is nearly always a mistake, and it is far cheaper to read in a boot message than to debug
 * a value that is silently the wrong instance. The same declaration repeated (the identical class,
 * the identical provider object) is not a conflict - it is deduplicated, which is what lets
 * `pipeServer` keep passing the root list while the graph declares it too.
 *
 * @param Class root module class
 * @returns the providers, deduplicated by token
 * @throws Error when two modules declare different providers for one token
 */
export function collectSharedProviders(Class: Function | IProvider): Array<IProvider> {
  const declared: Map<any, IProvider> = new Map();
  const owner: Map<any, any> = new Map();
  walkModuleGraph(Class, (moduleClass, config) => {
    for (const item of config.shared_providers ?? []) {
      const provider: IProvider = verifyProvider(item);
      const existing: IProvider | undefined = declared.get(provider.provide);
      if (existing === undefined) {
        declared.set(provider.provide, provider);
        owner.set(provider.provide, moduleClass);
        continue;
      }
      if (isSameDeclaration(existing, provider)) {
        continue;
      }
      throw new Error(
        `Shared provider ${getProviderName(provider.provide)} is declared in both ` +
        `${nameOf(owner.get(provider.provide))} and ${nameOf(moduleClass)}, remove one of them`
      );
    }
  });
  return [...declared.values()];
}

/**
 * Is this the very same declaration, not a competing one?
 * @param left first declaration
 * @param right second declaration
 */
function isSameDeclaration(left: IProvider, right: IProvider): boolean {
  return left.provide === right.provide &&
    left.useClass === right.useClass &&
    left.useValue === right.useValue &&
    left.useFactory === right.useFactory;
}

/**
 * A module name for a message
 *
 * Every module of a graph is a class - `walkModuleGraph` skips a token that is not - so the name is
 * always available.
 *
 * @param moduleClass the module class
 */
function nameOf(moduleClass: any): string {
  return (moduleClass as Function).name;
}
