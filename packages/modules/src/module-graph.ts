import {getProviderName, IProvider, verifyProvider} from "@typeix/di";
import {getClassMetadata} from "@typeix/metadata";
import {IModuleMetadata} from "./imodule";
import {Module} from "./module";

/**
 * @since 9.7.0
 * @function
 * @name walkModuleGraph
 *
 * @description
 * Visit every module of an import graph without instantiating anything.
 *
 * Only class metadata is read, so the walk runs before the injectors exist and costs one
 * `getClassMetadata` per module. Modules are visited **dependencies first** - an imported module
 * before the module importing it - which is the order shared providers and bootstrap contributors
 * are installed in: a module may depend on what it imports, and the root module comes last.
 *
 * A token is visited once, so a diamond graph (`A -> B, C -> D`) does not process `D` twice.
 *
 * @param Class root module class
 * @param visit called with each module class and its metadata
 * @param seen tokens already visited, exposed for the recursive calls
 */
export function walkModuleGraph(
  Class: Function | IProvider,
  visit: (moduleClass: any, metadata: IModuleMetadata) => void,
  seen: Set<any> = new Set()
): void {
  /**
   * Only a class can carry `@Module` metadata - a string, symbol or `undefined` has nothing to walk
   * into.
   */
  const token: any = moduleTokenOf(Class);
  if (typeof token !== "function" || seen.has(token)) {
    return;
  }
  seen.add(token);
  const config: IModuleMetadata = getClassMetadata(Module, token)?.args;
  if (config === undefined) {
    return;
  }
  for (const imported of config.imports ?? []) {
    walkModuleGraph(imported, visit, seen);
  }
  visit(token, config);
}

/**
 * @since 9.7.0
 * @function
 * @name moduleTokenOf
 *
 * @description
 * The token of a module class or provider.
 *
 * `verifyProvider` wraps a class and leaves anything else untouched, so a string, symbol or
 * `undefined` arrives as itself rather than as `{provide: token}`. Normalising in one place keeps
 * every lookup from dereferencing `undefined` when a caller passes a value that is not a module
 * token at all.
 *
 * @param Class the module class or provider
 */
export function moduleTokenOf(Class: Function | IProvider): any {
  const provider: any = verifyProvider(Class);
  return provider?.provide === undefined ? provider : provider.provide;
}

/**
 * @since 9.7.0
 * @function
 * @name moduleMetadataOf
 *
 * @description
 * The `@Module` metadata of a class, with a boot error when there is none.
 *
 * Without this an undecorated import fails later with `Cannot read properties of undefined
 * (reading 'args')`, which names neither the class nor the mistake.
 *
 * @param Class a module class or its provider
 * @returns the metadata
 * @throws Error when the token is not a class, or the class is not decorated
 */
export function moduleMetadataOf(Class: Function | IProvider): IModuleMetadata {
  const token: any = moduleTokenOf(Class);
  if (typeof token !== "function") {
    throw new Error(
      `Module ${getProviderName(token) ?? String(token)} is not a class, ` +
      "only a class decorated with @Module can be initialized or imported"
    );
  }
  const config: IModuleMetadata = getClassMetadata(Module, token)?.args;
  if (config === undefined) {
    throw new Error(
      `Module ${token.name} is not decorated with @Module, ` +
      "only a class decorated with @Module can be initialized or imported"
    );
  }
  return config;
}

/**
 * @since 9.7.0
 * @function
 * @name cycleError
 *
 * @description
 * The error a circular import fails the boot with.
 *
 * A module is registered only after its imports are resolved, so two modules importing each other
 * used to recurse until the stack ran out. The walk in progress knows the path, so the error can
 * name it: `Circular module import: A -> B -> A`.
 *
 * @param initializing tokens whose imports are being resolved
 * @param token the module that was reached again
 */
export function cycleError(initializing: Set<any>, token: any): Error {
  const path: Array<any> = [...initializing];
  const start = path.indexOf(token);
  const cycle = [...(start === -1 ? path : path.slice(start)), token];
  return new Error(`Circular module import: ${cycle.map(getProviderName).join(" -> ")}`);
}
