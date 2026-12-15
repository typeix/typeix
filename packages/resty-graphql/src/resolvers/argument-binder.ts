import {GraphQLFieldConfigArgumentMap, GraphQLInputObjectType} from "graphql";
import {IMetadata} from "@typeix/metadata";
import {isDefined, isFunction, isObject, isString} from "@typeix/utils";
import {Args, Context, Info, Parent} from "../decorators/params";
import {InputType} from "../decorators/types";
import {getClassMetadataSafe} from "../helpers/decorator-safe";
import {getDesignParamTypes, getTargetMetadata} from "../helpers/metadata";
import {resolveThunk, TypeRegistry} from "../schema/type-registry";

/**
 * Where a single handler parameter value comes from
 */
export type ParameterBinding =
  | {kind: "arg"; name: string}
  | {kind: "argsObject"; fields: Array<string>}
  | {kind: "argsRaw"}
  | {kind: "parent"}
  | {kind: "context"}
  | {kind: "info"}
  | {kind: "inject"; token: any};

/**
 * @since 9.0.0
 * @interface
 * @name ArgumentPlan
 *
 * @description
 * Argument definitions for the graphql field plus the parameter bindings of the handler
 */
export interface ArgumentPlan {
  argDefinitions: GraphQLFieldConfigArgumentMap;
  bindings: Array<ParameterBinding>;
}

const PARAMETER_DECORATORS: Array<Function> = [Args, Parent, Context, Info];

/**
 * Pick the parameter decorator record of an index, the last applied decorator wins
 * @param records
 * @param propertyKey
 */
function parameterRecords(records: Array<IMetadata>, propertyKey: string | symbol): Map<number, IMetadata> {
  const result = new Map<number, IMetadata>();
  records
    .filter(item => item.propertyKey === propertyKey && item.type === "parameter")
    .forEach(item => result.set(item.paramIndex ?? 0, item));
  return result;
}

/**
 * Build the argument plan of a resolver method.
 *
 * Parameter metadata is read from a fresh `getAllMetadataForTarget` array and never
 * through `Injector.Sync.getProviders`, which splices into the cached
 * `design:paramtypes` array and would corrupt dependency injection for the method.
 *
 * @param resolverClass
 * @param propertyKey
 * @param registry
 */
export function buildArgumentPlan(
  resolverClass: Function,
  propertyKey: string | symbol,
  registry: TypeRegistry
): ArgumentPlan {
  const records = getTargetMetadata(resolverClass);
  const paramTypes = getDesignParamTypes(records, propertyKey);
  const decorated = parameterRecords(records, propertyKey);
  const size = Math.max(
    paramTypes.length,
    decorated.size === 0 ? 0 : Math.max(...Array.from(decorated.keys())) + 1
  );
  const argDefinitions: GraphQLFieldConfigArgumentMap = {};
  const bindings: Array<ParameterBinding> = [];
  for (let index = 0; index < size; index++) {
    const record = decorated.get(index);
    bindings.push(bindingOf(record, paramTypes[index], argDefinitions, registry, resolverClass, propertyKey, index));
  }
  return {argDefinitions, bindings};
}

function bindingOf(
  record: IMetadata | undefined,
  paramType: any,
  argDefinitions: GraphQLFieldConfigArgumentMap,
  registry: TypeRegistry,
  resolverClass: Function,
  propertyKey: string | symbol,
  index: number
): ParameterBinding {
  if (!record || !isFunction(record.decorator) || PARAMETER_DECORATORS.indexOf(record.decorator) === -1) {
    /**
     * Any parameter decorator carrying a `token` in its arguments is a DI binding: `@Inject(token)`
     * from `@typeix/di` and parameter decorators from other typeix packages such as
     * `@CurrentIdentity()` built on `createParameterDecorator(..., {token})`.
     */
    return {
      kind: "inject",
      token: isDefined(record?.args?.token) ? record?.args?.token : paramType
    };
  }
  if (record.decorator === Parent) {
    return {kind: "parent"};
  }
  if (record.decorator === Context) {
    return {kind: "context"};
  }
  if (record.decorator === Info) {
    return {kind: "info"};
  }
  const options = isObject(record.args) ? record.args : {};
  const declared = options.type ?? paramType;
  if (isString(options.name) && options.name.length > 0) {
    argDefinitions[options.name] = {
      type: mapInputType(declared, options, registry),
      description: options.description,
      defaultValue: options.defaultValue
    };
    return {kind: "arg", name: options.name};
  }
  const resolved = resolveThunk(declared);
  if (isFunction(resolved) && getClassMetadataSafe(InputType, resolved)) {
    const input = registry.registerInput(resolved) as GraphQLInputObjectType;
    const fields = input.getFields();
    const names = Object.keys(fields);
    for (const name of names) {
      argDefinitions[name] = {type: fields[name].type};
    }
    return {kind: "argsObject", fields: names};
  }
  registry.warn(
    `${resolverClass.name}.${String(propertyKey)}: parameter ${index} binds all arguments but has no @InputType ` +
    "type, it receives the raw argument object"
  );
  return {kind: "argsRaw"};
}

function mapInputType(declared: any, options: any, registry: TypeRegistry): any {
  return registry.mapType(resolveThunk(declared), options.nullable === true || options.defaultValue !== undefined);
}

/**
 * @since 9.0.0
 * @interface
 * @name ArgumentSource
 *
 * @description
 * Values available while binding handler arguments
 */
export interface ArgumentSource {
  args: Record<string, any>;
  parent: any;
  context: any;
  info: any;
  injector: any;
}

/**
 * Bind handler arguments from a graphql execution
 * @param plan
 * @param source
 */
export function bindArguments(plan: ArgumentPlan, source: ArgumentSource): Array<any> {
  return plan.bindings.map((binding, index) => valueOf(binding, source, index));
}

function valueOf(binding: ParameterBinding, source: ArgumentSource, index: number): any {
  switch (binding.kind) {
    case "arg":
      return source.args?.[binding.name];
    case "argsObject":
      return binding.fields.reduce((result, field) => {
        result[field] = source.args?.[field];
        return result;
      }, {} as Record<string, any>);
    case "argsRaw":
      return source.args;
    case "parent":
      return source.parent;
    case "context":
      return source.context;
    case "info":
      return source.info;
    default:
      if (!source.injector) {
        throw new Error(
          `@typeix/resty-graphql: parameter ${index} is injected but the graphql context has no "injector"`
        );
      }
      return source.injector.get(binding.token);
  }
}
