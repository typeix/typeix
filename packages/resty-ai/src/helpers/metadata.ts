import {getAllMetadataForTarget, IMetadata} from "@typeix/metadata";
import {isFunction} from "@typeix/utils";

/**
 * Read decorator metadata of a class.
 *
 * Never uses `Injector.Sync.getAllMetadataForTarget`, that one returns a cached array shared with
 * the runtime injector and a scanner must not mutate it.
 *
 * @param Class the class to read
 */
export function getTargetMetadata(Class: Function): Array<IMetadata> {
  return isFunction(Class) ? getAllMetadataForTarget(Class) : [];
}

/**
 * First record of a decorator
 * @param records every metadata record of the class
 * @param decorator the decorator function
 * @param propertyKey restricts the search to one member
 */
export function findDecorator(
  records: Array<IMetadata>,
  decorator: Function,
  propertyKey?: string | symbol
): IMetadata | undefined {
  return records.find(item => item.decorator === decorator &&
    (propertyKey === undefined || item.propertyKey === propertyKey));
}
