import {createParameterDecorator} from "@typeix/metadata";
import {isFunction} from "@typeix/utils";

/**
 * @since 9.0.0
 * @interface
 * @name ArgsOptions
 *
 * @description
 * Argument binding options
 */
export interface ArgsOptions {
  /** argument name, omitted for a whole input object */
  name?: string;
  /** explicit type, needed when the parameter type cannot be reflected */
  type?: any;
  nullable?: boolean;
  description?: string;
  defaultValue?: any;
}

function argsOptions(nameOrOptions?: string | ArgsOptions | (() => any), type?: any): ArgsOptions {
  if (isFunction(nameOrOptions)) {
    return {type: nameOrOptions};
  }
  if (typeof nameOrOptions === "string") {
    return {name: nameOrOptions, type};
  }
  return {...(nameOrOptions ?? {})};
}

/**
 * Bind a graphql argument to a handler parameter
 * @decorator
 * @function
 * @name Args
 *
 * @param {string|ArgsOptions|Function} nameOrOptions
 * @param {Function} type
 * @returns {ParameterDecorator}
 *
 * @example
 * \@Query(() => User)
 * user(\@Args("id") id: string) {}
 *
 * \@Mutation(() => User)
 * create(\@Args() input: CreateUserInput) {}
 */
export function Args(nameOrOptions?: string | ArgsOptions | (() => any), type?: any): ParameterDecorator {
  return createParameterDecorator(Args, argsOptions(nameOrOptions, type));
}

/**
 * Bind the parent object of a field resolver
 * @decorator
 * @function
 * @name Parent
 *
 * @returns {ParameterDecorator}
 */
export function Parent(): ParameterDecorator {
  return createParameterDecorator(Parent, {});
}

/**
 * Bind the graphql context
 * @decorator
 * @function
 * @name Context
 *
 * @returns {ParameterDecorator}
 */
export function Context(): ParameterDecorator {
  return createParameterDecorator(Context, {});
}

/**
 * Bind the graphql resolve info
 * @decorator
 * @function
 * @name Info
 *
 * @returns {ParameterDecorator}
 */
export function Info(): ParameterDecorator {
  return createParameterDecorator(Info, {});
}
