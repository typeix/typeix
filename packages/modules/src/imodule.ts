import {IProvider} from "@typeix/di";

/**
 * @since 1.0.0
 * @interface
 * @name IModuleMetadata
 * @param {Array<Function|IProvider>} imports
 * @param {Array<Function|IProvider>} exports
 * @param {Array<IProvider|Function>} providers
 * @param {Array<IProvider|Function>} shared_providers
 *
 * @description
 * Bootstrap class config metadata
 */
export interface IModuleMetadata {
  imports?: Array<Function | IProvider>;
  exports?: Array<Function | IProvider>;
  providers?: Array<Function | IProvider>;
  /**
   * @since 9.7.0
   *
   * Providers built once on the shared injector, so every module of the application resolves them.
   *
   * Any module may declare them: importing the module is enough. A token declared by two modules
   * fails the boot naming both, because a duplicate global binding is almost always a mistake.
   */
  shared_providers?: Array<Function | IProvider>;
}
