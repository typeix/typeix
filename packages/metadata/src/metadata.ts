import {
  inArray,
  isTruthy,
  isFalsy,
  uuid,
  isNumber,
  isFunction,
  isDefined,
  isString,
  isSymbol,
  isNull,
  isObject,
  isArray,
  flatten
} from "@typeix/utils";
import "reflect-metadata";

const TX_PREFIX = "@typeix";
const TX_NAME = `${TX_PREFIX}:name`;
const TX_UUID = `${TX_PREFIX}:uuid`;
const TX_ID = `${TX_PREFIX}:id`;
const TX_TYPE = `${TX_PREFIX}:type`;
export const TS_PARAMS = "design:paramtypes";
export const TS_TYPE = "design:type";
export const TS_RETURN = "design:returntype";

/**
 * Metadata revision counter.
 *
 * Every write or delete through this module bumps it. Caches built on top of the
 * metadata store compare the revision they were built from with the current one,
 * so a decorator applied after a scan invalidates that scan instead of being
 * silently ignored.
 */
let METADATA_VERSION = 0;

/**
 * Current metadata revision
 * @since 9.0.0
 */
export function getMetadataVersion(): number {
  return METADATA_VERSION;
}

/**
 * Invalidate every cache built from this module and start a new revision
 * @since 9.0.0
 */
export function clearMetadataCache(): void {
  METADATA_VERSION++;
}

/**
 * @param name of decorator
 * @param key metadata key
 * @param args decorator args
 * @param paramIndex if decorator is parameter type
 */
export interface IMetadata {
  args: any;
  metadataKey: string;
  type?: string;
  decoratorType?: string;
  decorator?: Function;
  propertyKey?: string | symbol;
  paramIndex?: number;
  identifier?: string;
  designType?: any;
  designParam?: any;
  designReturn?: any;
}

/**
 * Define metadata
 * @param metadataKey
 * @param metadataValue
 * @param {Object} target
 * @param {string | symbol} targetKey
 */
export function defineMetadata(metadataKey: any, metadataValue: any, target: Object, targetKey?: string | symbol): void {
  if (inArray([ TS_TYPE, TS_PARAMS, TS_RETURN ], metadataKey)) {
    throw new Error(`You can't override typescript metadata: ${TS_TYPE}, ${TS_PARAMS}, ${TS_RETURN}`);
  }
  if (targetKey === undefined) {
    Reflect.defineMetadata(metadataKey, metadataValue, target);
  } else {
    Reflect.defineMetadata(metadataKey, metadataValue, target, targetKey);
  }
  clearMetadataCache();
}

/**
 * Has metadata
 * @param metadataKey
 * @param {Object} target
 * @param {string | symbol} targetKey
 * @returns {boolean}
 */
export function hasMetadata(metadataKey: any, target: Object, targetKey?: string | symbol): boolean {
  try {
    return targetKey === undefined ?
      Reflect.hasMetadata(metadataKey, target) :
      Reflect.hasMetadata(metadataKey, target, targetKey);
  } catch {
    return false;
  }
}

/**
 * Has own metadata
 * @param metadataKey
 * @param {Object} target
 * @param {string | symbol} targetKey
 * @returns {boolean}
 */
export function hasOwnMetadata(metadataKey: any, target: Object, targetKey?: string | symbol): boolean {
  try {
    return targetKey === undefined ?
      Reflect.hasOwnMetadata(metadataKey, target) :
      Reflect.hasOwnMetadata(metadataKey, target, targetKey);
  } catch {
    return false;
  }
}

/**
 * Get metadata key
 * @param metadataKey
 * @param {Object} target
 * @param {string | symbol} targetKey
 * @returns {any}
 */
export function getMetadata(metadataKey: any, target: Object, targetKey?: string | symbol): any {
  return targetKey === undefined ?
    Reflect.getMetadata(metadataKey, target) :
    Reflect.getMetadata(metadataKey, target, targetKey);
}

/**
 * Get own metadata
 * @param metadataKey
 * @param {Object} target
 * @param {string | symbol} targetKey
 * @returns {any}
 */
export function getOwnMetadata(metadataKey: any, target: Object, targetKey?: string | symbol): any {
  return targetKey === undefined ?
    Reflect.getOwnMetadata(metadataKey, target) :
    Reflect.getOwnMetadata(metadataKey, target, targetKey);
}

/**
 * Get metadata keys
 * @param {Object} target
 * @param {string | symbol} targetKey
 * @returns {any[]}
 */
export function getMetadataKeys(target: Object, targetKey?: string | symbol): any[] {
  return targetKey === undefined ?
    Reflect.getMetadataKeys(target) :
    Reflect.getMetadataKeys(target, targetKey);
}

/**
 * Get own metadata keys
 * @param {Object} target
 * @param {string | symbol} targetKey
 * @returns {any[]}
 */
export function getOwnMetadataKeys(target: Object, targetKey?: string | symbol): any[] {
  return targetKey === undefined ?
    Reflect.getOwnMetadataKeys(target) :
    Reflect.getOwnMetadataKeys(target, targetKey);
}

/**
 * Delete metadata
 * @param metadataKey
 * @param {Object} target
 * @param {string | symbol} targetKey
 * @returns {boolean}
 */
export function deleteMetadata(metadataKey: any, target: Object, targetKey?: string | symbol): boolean {
  if (inArray([ TS_TYPE, TS_PARAMS, TS_RETURN ], metadataKey)) {
    throw new Error(`You can't delete typescript metadata: ${TS_TYPE}, ${TS_PARAMS}, ${TS_RETURN}`);
  }
  try {
    const deleted = targetKey === undefined ?
      Reflect.deleteMetadata(metadataKey, target) :
      Reflect.deleteMetadata(metadataKey, target, targetKey);
    if (deleted) {
      clearMetadataCache();
    }
    return deleted;
  } catch {
    return false;
  }
}

/**
 * Check if decorator
 * @param decorator
 */
export function isDecorator(decorator: Function): boolean {
  return isTruthy(decorator[TX_ID]);
}
/**
 * Get Decorator id
 * @param decorator
 * @param index
 */
export function getDecoratorId(decorator: Function, index?: number): string {
  if (isFalsy(decorator[TX_ID])) {
    throw new TypeError(`Decorator must be created via @typeix decorator functions: ${decorator.toString()}`);
  }
  return decorator[TX_ID] + (isNumber(index) ? `:${index}` : "");
}

/**
 * Return decorator UUID
 * @param decorator
 */
export function getDecoratorUUID(decorator: Function): string {
  if (isFalsy(decorator[TX_UUID])) {
    throw new TypeError(`Decorator must be created via @typeix decorator functions: ${decorator.toString()}`);
  }
  return decorator[TX_UUID];
}


/**
 * Get decorator type
 * @param decorator
 */
export function getDecoratorType(decorator: Function): string {
  if (isFalsy(decorator[TX_TYPE])) {
    throw new TypeError(`Decorator must be created via @typeix decorator functions: ${decorator.toString()}`);
  }
  return decorator[TX_TYPE];
}

/**
 * Get decorator name
 * @param decorator
 */
export function getDecoratorName(decorator: Function): string {
  if (isFalsy(decorator[TX_NAME])) {
    throw new TypeError(`Decorator must be created via @typeix decorator functions: ${decorator.toString()}`);
  }
  return decorator[TX_NAME];
}

/**
 * Validate decorator lookup
 * @param decorator
 * @param name
 */
export function validateDecorator(decorator: Function, name: string): void {
  let type = getDecoratorType(decorator);
  if (type !== name) {
    switch (type) {
      case "constructor":
        throw new TypeError(`Invalid ${getDecoratorName(decorator)} decorator get lookup, use: getClassDecorator`);
      case "property":
        throw new TypeError(`Invalid ${getDecoratorName(decorator)} decorator get lookup, use: getPropertyDecorator`);
      case "parameter":
        throw new TypeError(`Invalid ${getDecoratorName(decorator)} decorator get lookup, use: getParameterDecorator`);
      case "method":
        throw new TypeError(`Invalid ${getDecoratorName(decorator)} decorator get lookup, use: getMethodDecorator`);
    }
  }
}


/**
 * Has property descriptor check
 * @param decorator
 * @param target
 * @param targetKey
 * @param index
 */
export function hasDecorator(decorator: Function, target: Function, targetKey?: string, index?: number): boolean;
export function hasDecorator(decorator: Function, target: object, targetKey?: string, index?: number): boolean;
export function hasDecorator(decorator: Function, target: Function, targetKey?: symbol, index?: number): boolean;
export function hasDecorator(decorator: Function, target: object, targetKey?: symbol, index?: number): boolean;
export function hasDecorator(decorator: any, target?: any, targetKey?: any, index?: number): boolean {
  return isDecorator(decorator) ? hasMetadata(getDecoratorId(decorator, index), target, targetKey) : false;
}

/**
 * Return decorator metadata
 * @param decorator
 * @param target
 */
export function getClassMetadata(decorator: Function, target: Function): IMetadata;
export function getClassMetadata(decorator: Function, target: Function): IMetadata;
export function getClassMetadata(decorator: any, target: Function): IMetadata {
  validateDecorator(decorator, "constructor");
  return <IMetadata>getMetadata(getDecoratorId(decorator), target);
}

/**
 * Return decorator metadata
 * @param decorator
 * @param target
 * @param targetKey
 */
export function getPropertyMetadata(decorator: Function, target: Function, targetKey: string): IMetadata;
export function getPropertyMetadata(decorator: Function, target: Function, targetKey: symbol): IMetadata;
export function getPropertyMetadata(decorator: any, target: Function, targetKey: any): IMetadata {
  validateDecorator(decorator, "property");
  return <IMetadata>getMetadata(getDecoratorId(decorator), target.prototype, targetKey);
}

/**
 * Return decorator metadata
 * @param decorator
 * @param target
 * @param targetKey
 * @param isStatic
 */
declare type IMetadataOrListOfIMetadata = IMetadata | Array<IMetadata>;
export function getMethodMetadata(decorator: Function, target: Function, targetKey: string, isStatic?: boolean): IMetadataOrListOfIMetadata;
export function getMethodMetadata(decorator: Function, target: Function, targetKey: symbol, isStatic?: boolean): IMetadataOrListOfIMetadata;
export function getMethodMetadata(decorator: any, target: Function, targetKey: any, isStatic = false): IMetadataOrListOfIMetadata {
  validateDecorator(decorator, "method");
  return <IMetadataOrListOfIMetadata>getMetadata(getDecoratorId(decorator), !!isStatic ? target : target.prototype, targetKey);
}

/**
 * Return decorator metadata
 * @param decorator
 * @param target
 * @param index
 * @param targetKey
 */
export function getParameterMetadata(decorator: Function, target: Function, index: number, targetKey: string): IMetadata;
export function getParameterMetadata(decorator: Function, target: Function, index: number, targetKey: symbol): IMetadata;
export function getParameterMetadata(decorator: any, target: Function, index: number, targetKey: any): IMetadata {
  validateDecorator(decorator, "parameter");
  return <IMetadata>getMetadata(getDecoratorId(decorator, index), target.prototype, targetKey);
}

/**
 * Map to metadata
 * @param key
 */
function mapKeyToMetadata(key: IDecoratorMetadataKey): IMetadata {
  let metadata = getMetadata(key.metadataKey, key.target, key.propertyKey);
  if (key.metadataKey.includes(TX_PREFIX)) {
    return metadata;
  }
  return <IMetadata> {
    args: metadata,
    propertyKey: isDefined(key.propertyKey) ? key.propertyKey : "constructor",
    metadataKey: key.metadataKey
  };
}
/**
 * Framework prototypes can never carry a typeix decorator: decorators are only applied to
 * classes and their members, and this library rejects static property/method decoration.
 * Walking them is pure waste, Function.prototype and Object.prototype alone account for
 * most metadata key lookups on a plain class.
 *
 * @param target
 */
function isFrameworkPrototype(target: any): boolean {
  return target === Function.prototype || target === Object.prototype;
}

/**
 * Dedupe signature of a metadata key, the same pair a merge has to compare
 * @param item
 */
function keySignature(item: IDecoratorMetadataKey): string {
  return `${item.metadataKey}\u0000${String(item.propertyKey)}`;
}

/**
 * Merge two decorator keys, the first list wins on duplicates
 * @param a
 * @param b
 */
function mergeKeys(a: Array<IDecoratorMetadataKey>, b: Array<IDecoratorMetadataKey>) {
  const seen = new Set<string>(a.map(keySignature));
  const merged = a.slice();
  for (const item of b) {
    const signature = keySignature(item);
    if (seen.has(signature)) {
      continue;
    }
    seen.add(signature);
    merged.push(item);
  }
  return merged;
}

/**
 * Low level decorator api
 */
interface IDecoratorMetadataKey {
  propertyKey?: string | symbol;
  metadataKey: string;
  target: Object;
}

/**
 * Get decorator metadata keys
 * @param target
 * @param targetKey
 */
export function getMetadataKeysForTarget(target: Function, targetKey?: string | symbol): Array<IDecoratorMetadataKey> {
  let _target: any = isObject(target.prototype) && !!targetKey ? target.prototype : target;
  return getMetadataKeys(_target, targetKey)
    .map(key => {
      return {
        propertyKey: targetKey,
        target: _target,
        metadataKey: key
      };
    });
}

/**
 * Get decorator metadata
 *
 * An undefined record is dropped: `defineMetadata(key, undefined, target)` is a legal way to say
 * "nothing here", but a metadata list containing `undefined` makes every consumer that walks it
 * dereference a missing item - the injector reads `item.metadataKey` and throws.
 *
 * @param target
 * @param targetKey
 */
export function getMetadataForTarget(target: Function, targetKey?: string | symbol): Array<IMetadata> {
  let keys = getMetadataKeysForTarget(target, targetKey), proto = Object.getPrototypeOf(target);
  if (!isNull(proto) && !isFrameworkPrototype(proto)) {
    keys = mergeKeys(keys, getMetadataKeysForTarget(proto, targetKey));
  }
  return flatten(keys.map(item => mapKeyToMetadata(item))).filter(item => isDefined(item));
}

/**
 * Property, parameter and method keys a decorator was applied to.
 *
 * `Reflect.ownKeys` only reports keys that exist on the object, and a TypeScript property
 * declaration without an initializer compiles to nothing. Decorator keys are therefore
 * remembered at decoration time, so metadata discovery does not depend on the property
 * being defined on the prototype.
 */
const decoratedKeys = new WeakMap<object, Set<string | symbol>>();

function rememberDecoratedKey(target: any, propertyKey: any, type?: string): void {
  if (type === "constructor" || !isDefined(propertyKey)) {
    return;
  }
  const keys = decoratedKeys.get(target) ?? new Set<string | symbol>();
  keys.add(propertyKey);
  decoratedKeys.set(target, keys);
}

/**
 * Get all decorator keys
 * @param target
 */
export function getAllKeysForTarget(target: Function): Array<{ key?: string | symbol; target: Function }> {
  let keys: Array<{ key?: string | symbol; target: Function }> =
    isObject(target.prototype) ? [{target: target, key: undefined}] : [],
    _target: any = isObject(target.prototype) ? target.prototype : target;
  const ownKeys = new Set<string | symbol>();
  for (const key of Reflect.ownKeys(_target)) {
    if (isSymbol(key) || isString(key)) {
      ownKeys.add(key as string | symbol);
    }
  }
  for (const key of decoratedKeys.get(_target) ?? []) {
    ownKeys.add(key);
  }
  return keys.concat(
    Array.from(ownKeys).map(key => {
      return {
        key,
        target: _target
      };
    })
  );
}

/**
 * Get decorator metadata keys
 *
 * The prototype chain is walked iteratively with one dedupe set instead of merging at
 * every level, which turned the old build into O(n^2) on wide classes.
 *
 * @param target
 */
export function getAllMetadataKeysForTarget(target: Function): Array<IDecoratorMetadataKey> {
  const metadata: Array<IDecoratorMetadataKey> = [];
  const seen = new Set<string>();
  let current: any = target;
  while (isDefined(current) && !isNull(current) && !isFrameworkPrototype(current)) {
    for (const entry of getAllKeysForTarget(current)) {
      for (const item of getMetadataKeysForTarget(entry.target, entry.key)) {
        const signature = keySignature(item);
        if (seen.has(signature)) {
          continue;
        }
        seen.add(signature);
        metadata.push(item);
      }
    }
    current = Object.getPrototypeOf(current);
  }
  return metadata;
}

interface ICachedMetadata {
  epoch: number;
  records: Array<IMetadata>;
}

/**
 * Resolved metadata per class, discarded when the metadata revision moves
 */
const allMetadataCache = new WeakMap<Function, ICachedMetadata>();

/**
 * Return decorator metadata
 *
 * The result is cached per class and validated against the metadata revision, a class
 * decorated after a scan is scanned again. A copy is returned so a caller cannot corrupt
 * the cached array.
 *
 * @param target
 */
export function getAllMetadataForTarget(target: Function): Array<IMetadata> {
  const epoch = METADATA_VERSION;
  const cached = allMetadataCache.get(target);
  if (cached !== undefined && cached.epoch === epoch) {
    return cached.records.slice();
  }
  const records = flatten(getAllMetadataKeysForTarget(target).map(item => mapKeyToMetadata(item)))
    .filter(item => isDefined(item));
  allMetadataCache.set(target, {epoch, records});
  return records.slice();
}

/**
 * Internal decorator type validator
 * @param target
 * @param parameterOrDescriptor
 * @param propertyKey
 * @param type
 */
function getType(target: any, parameterOrDescriptor: any, propertyKey: any, type: string) {
  type = type === "mixed" ? isNumber(parameterOrDescriptor) ? "parameter" : "property" : type;
  if (inArray([ "property", "parameter" ], type) && isFunction(target) && isDefined(propertyKey)) {
    throw new TypeError(`Decorator can´t be declared on static method/property: ${propertyKey}`);
  }
  return type === "method" && isFunction(target) ? "static" : type;
}

/**
 * Main Decorator
 * @param decorator
 * @param type
 * @param args
 */
function decorate(decorator: Function, type: string, args?: object): any {
  if (isFalsy(decorator.name)) {
    throw new TypeError([
      "Decorator can't be anonymous function",
      `you need to pass function declaration or function expression: ${decorator.toString()}`
    ].join());
  }
  if (isFalsy(decorator[TX_ID])) {
    decorator[TX_UUID] = uuid();
    decorator[TX_ID] = `${TX_PREFIX}:${type}:${decorator.name}:${decorator[TX_UUID]}`;
    decorator[TX_NAME] = decorator.name;
    decorator[TX_TYPE] = type;
  }
  return (target: any, propertyKey?: any, parameterOrDescriptor?: any) => {
    let metadata: IMetadata = {
      args: isTruthy(args) ? {...args} : {},
      decorator: decorator,
      decoratorType: type,
      type: getType(target, parameterOrDescriptor, propertyKey, type),
      metadataKey: ""
    };

    if (isNumber(parameterOrDescriptor)) {
      metadata.paramIndex = parameterOrDescriptor;
    }

    metadata.propertyKey = isTruthy(propertyKey) ? propertyKey : "constructor";

    if (hasMetadata(TS_TYPE, target, propertyKey)) {
      metadata.designType = getMetadata(TS_TYPE, target, propertyKey);
    }

    if (hasMetadata(TS_PARAMS, target, propertyKey)) {
      metadata.designParam = getMetadata(TS_PARAMS, target, propertyKey);
    }

    if (hasMetadata(TS_RETURN, target, propertyKey)) {
      metadata.designReturn = getMetadata(TS_RETURN, target, propertyKey);
    }

    metadata.metadataKey = getDecoratorId(decorator, metadata.paramIndex);
    if (hasMetadata(metadata.metadataKey, target, propertyKey) && metadata.type === "method") {
      const currentMetadata = getMetadata(metadata.metadataKey, target, propertyKey);
      if (isArray(currentMetadata)) {
        currentMetadata.push(metadata);
        defineMetadata(metadata.metadataKey, currentMetadata, target, propertyKey);
      } else {
        defineMetadata(metadata.metadataKey, Array.of(currentMetadata, metadata), target, propertyKey);
      }
    } else {
      defineMetadata(metadata.metadataKey, metadata, target, propertyKey);
    }
    rememberDecoratedKey(target, propertyKey, metadata.type);
    /**
     * Only a class decorator may return a value, and TypeScript replaces the class with it.
     * Property, parameter and method decorators must return undefined: the legacy `__decorate`
     * helper of a CommonJS target runs `Object.defineProperty(target, key, returnedValue)`, so
     * returning the prototype turns every decorated property into a non writable prototype
     * property and `new Model(); model.id = 1` throws "Cannot assign to read only property".
     * `Reflect.decorate` from reflect-metadata makes the same mistake with a returned object.
     */
    return type === "constructor" ? target : undefined;
  };
}


/**
 * Create class decorator
 * @param decorator
 * @param args
 */
export function createClassDecorator(decorator: Function, args?: object): ClassDecorator {
  return decorate(decorator, "constructor", args);
}

/**
 * Create property decorator
 * @param decorator
 * @param args
 */
export function createPropertyDecorator(decorator: Function, args?: object): PropertyDecorator {
  return decorate(decorator, "property", args);
}

/**
 * Create parameter decorator
 * @param decorator
 * @param args
 */
export function createParameterDecorator(decorator: Function, args?: object): ParameterDecorator {
  return decorate(decorator, "parameter", args);
}

/**
 * Mixed decoratory
 */
declare type MixedDecorator = (target: Object, propertyKey: string | symbol | undefined, parameterIndex?: number) => void;

/**
 * Create parameter and property decoratory
 * @param decorator
 * @param args
 */
export function createParameterAndPropertyDecorator(decorator: Function, args?: object): MixedDecorator {
  return decorate(decorator, "mixed", args);
}

/**
 * Create method decorator
 * @param decorator
 * @param args
 */
export function createMethodDecorator(decorator: Function, args?: object): MethodDecorator {
  return decorate(decorator, "method", args);
}
