import {createClassDecorator, createMethodDecorator} from "@typeix/metadata";
import {isFunction, isObject, isString} from "@typeix/utils";

/**
 * @since 9.0.0
 * @interface
 * @name OperationOptions
 *
 * @description
 * Query, mutation and resolve field options
 */
export interface OperationOptions {
  /** name override, defaults to the method key */
  name?: string;
  description?: string;
  deprecationReason?: string;
  /** result is nullable, defaults to false */
  nullable?: boolean;
  /** wrap the declared type in a list */
  isArray?: boolean;
}

/**
 * @since 9.0.0
 * @interface
 * @name ResolverOptions
 *
 * @description
 * Resolver class options
 */
export interface ResolverOptions {
  isAbstract?: boolean;
  /**
   * Resolver instance lifetime, defaults to `"request"`.
   *
   * `"request"` builds the resolver once per graphql http request from a child injector,
   * which matches resty controller semantics. `"singleton"` resolves it once from the
   * module injector, which is faster for high fan out field resolvers but must never
   * hold per request state.
   */
  scope?: "request" | "singleton";
}

function operationArgs(typeOrOptions?: any, options?: OperationOptions): any {
  if (isFunction(typeOrOptions)) {
    return {...(options ?? {}), type: typeOrOptions};
  }
  if (isString(typeOrOptions)) {
    return {...(options ?? {}), name: typeOrOptions};
  }
  return {...(isObject(typeOrOptions) ? typeOrOptions : {})};
}

/**
 * Declare a resolver class
 * @decorator
 * @function
 * @name Resolver
 *
 * @param {Function} typeFn thunk returning the object type this resolver belongs to
 * @param {ResolverOptions} options
 * @returns {ClassDecorator}
 *
 * @description
 * The resolver class must be registered in a module `providers` array, it is
 * resolved through the module injector for every operation.
 */
export function Resolver(typeFn?: () => any, options?: ResolverOptions): ClassDecorator {
  return createClassDecorator(Resolver, {type: typeFn, ...(options ?? {})});
}

/**
 * Declare a query field
 * @decorator
 * @function
 * @name Query
 *
 * @param {Function} typeFn thunk returning the result type
 * @param {OperationOptions} options
 * @returns {MethodDecorator}
 *
 * @example
 * \@Query(() => [User])
 * users(): Promise<User[]> {
 *   return this.service.list();
 * }
 */
export function Query(typeFn?: any, options?: OperationOptions): MethodDecorator {
  return createMethodDecorator(Query, operationArgs(typeFn, options));
}

/**
 * Declare a mutation field
 * @decorator
 * @function
 * @name Mutation
 *
 * @param {Function} typeFn thunk returning the result type
 * @param {OperationOptions} options
 * @returns {MethodDecorator}
 */
export function Mutation(typeFn?: any, options?: OperationOptions): MethodDecorator {
  return createMethodDecorator(Mutation, operationArgs(typeFn, options));
}

/**
 * Declare a field resolver of the resolver object type
 * @decorator
 * @function
 * @name ResolveField
 *
 * @param {Function} typeFn thunk returning the field type
 * @param {OperationOptions} options
 * @returns {MethodDecorator}
 */
export function ResolveField(typeFn?: any, options?: OperationOptions): MethodDecorator {
  return createMethodDecorator(ResolveField, operationArgs(typeFn, options));
}
