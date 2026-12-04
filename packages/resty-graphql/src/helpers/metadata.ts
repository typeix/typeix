import {getAllMetadataForTarget, IMetadata, TS_PARAMS, TS_RETURN} from "@typeix/metadata";
import {isArray, isFunction} from "@typeix/utils";

/**
 * Read decorator metadata of a class.
 *
 * Never uses `Injector.Sync.getAllMetadataForTarget`, that one returns a cached
 * array shared with the runtime injector and resolver binding must not mutate it.
 *
 * @param Class
 */
export function getTargetMetadata(Class: Function): Array<IMetadata> {
  return isFunction(Class) ? getAllMetadataForTarget(Class) : [];
}

/**
 * First decorator record of a property/method
 * @param records
 * @param decorator
 * @param propertyKey
 */
export function findDecorator(
  records: Array<IMetadata>,
  decorator: Function,
  propertyKey?: string | symbol
): IMetadata | undefined {
  return records.find(item => item.decorator === decorator &&
    (propertyKey === undefined || item.propertyKey === propertyKey));
}

/**
 * All records of a decorator, stacked method decorators are flattened on read
 * @param records
 * @param decorator
 * @param propertyKey
 */
export function findAllDecorators(
  records: Array<IMetadata>,
  decorator: Function,
  propertyKey?: string | symbol
): Array<IMetadata> {
  return records.filter(item => item.decorator === decorator &&
    (propertyKey === undefined || item.propertyKey === propertyKey));
}

/**
 * Reflected parameter types, always a copy
 * @param records
 * @param propertyKey
 */
export function getDesignParamTypes(records: Array<IMetadata>, propertyKey: string | symbol): Array<any> {
  const record = records.find(item => item.propertyKey === propertyKey && item.metadataKey === TS_PARAMS);
  return isArray(record?.args) ? record.args.slice() : [];
}

/**
 * Reflected return type
 * @param records
 * @param propertyKey
 */
export function getDesignReturnType(records: Array<IMetadata>, propertyKey: string | symbol): any {
  return records.find(item => item.propertyKey === propertyKey && item.metadataKey === TS_RETURN)?.args;
}

/**
 * Resolve provider token to a class
 * @param provider Function | IProvider
 */
export function getProviderClass(provider: any): Function {
  if (isFunction(provider)) {
    return provider;
  }
  return provider?.provide ?? provider?.useClass;
}
