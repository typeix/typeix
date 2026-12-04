import {getClassMetadata, isDecorator} from "@typeix/metadata";
import {isFunction} from "@typeix/utils";

/**
 * Read class decorator arguments.
 *
 * `getClassMetadata` throws when the decorator was never initialized, which
 * happens whenever a decorator is not used anywhere in the process. Every read
 * must therefore be guarded with `isDecorator`.
 *
 * @param decorator
 * @param Class
 */
export function getClassMetadataSafe(decorator: Function, Class: Function): any {
  if (!isDecorator(decorator) || !isFunction(Class)) {
    return undefined;
  }
  try {
    return getClassMetadata(decorator, Class)?.args;
  } catch {
    return undefined;
  }
}
