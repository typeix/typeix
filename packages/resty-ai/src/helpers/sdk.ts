/**
 * @since 9.6.0
 * @function
 * @name loadPackage
 *
 * @description
 * Require a peer package once, and say which one is missing when it is not there.
 *
 * The provider families are optional peers: an application that only talks to Ollama must not be
 * forced to install `@ai-sdk/anthropic`. Every load therefore goes through here, so a missing
 * package is reported as a name and an install command at boot instead of a bare
 * `MODULE_NOT_FOUND` from deep inside the registry.
 *
 * `require` rather than `import` because the package builds to CommonJS like the rest of the
 * monorepo. Node 26 loads the ESM only `ai` package through `require` natively, which is what
 * makes that possible.
 *
 * @param name package to load
 * @param hint install hint appended to the error
 * @returns the module
 * @throws Error naming the package and the install command
 */
export function loadPackage(name: string, hint: string): any {
  let loaded: any;
  try {
    loaded = require(name);
  } catch (error) {
    throw new Error(
      `@typeix/resty-ai requires the package "${name}", ${hint}. Original error: ${messageOf(error)}`
    );
  }
  return loaded;
}

/**
 * The `ai` package itself.
 *
 * @returns the SDK entry point
 */
export function aiSdk(): any {
  return loadPackage("ai", "install it with: npm install ai");
}

/**
 * A message for a thrown value
 * @param error the failure
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
