import {GraphQLFieldConfigMap, GraphQLFieldResolver, GraphQLObjectType, GraphQLOutputType, GraphQLSchema} from "graphql";
import {getTelemetry, runInTelemetrySpan} from "@typeix/resty";
import {isFunction, isObject, isString} from "@typeix/utils";
import {Diagnostics, IDiagnostic} from "../diagnostics";
import {getClassMetadataSafe} from "../helpers/decorator-safe";
import {getDesignReturnType} from "../helpers/metadata";
import {ObjectType} from "../decorators/types";
import {ArgumentPlan, bindArguments, buildArgumentPlan} from "../resolvers/argument-binder";
import {ResolverInstance} from "../resolvers/request-scope";
import {ResolverDefinition} from "../resolvers/resolver-scanner";
import {resolveThunk, TypeRegistry} from "./type-registry";

/**
 * Diagnostics are attached to the schema under a symbol, it never leaks into SDL
 */
export const SCHEMA_DIAGNOSTICS = Symbol.for("@typeix:resty-graphql:diagnostics");

/**
 * @since 9.0.0
 * @interface
 * @name SchemaOptions
 *
 * @description
 * Schema generation options
 */
export interface SchemaOptions {
  /** throw when diagnostics were produced, defaults to true */
  strict?: boolean;
  /**
   * Resolve the instance of a resolver for one execution.
   *
   * `pipeGraphQL` supplies this to implement resolver scope: a request scoped resolver is
   * created from the per request child injector, a singleton from the module injector.
   * The injected services stay module scoped either way.
   */
  instanceFor?: (definition: ResolverDefinition, context: any) => ResolverInstance | Promise<ResolverInstance>;
}

/**
 * @since 9.0.0
 * @interface
 * @name SchemaResult
 *
 * @description
 * Generated schema and its diagnostics
 */
export interface SchemaResult {
  schema: GraphQLSchema;
  diagnostics: Array<IDiagnostic>;
  queries: number;
  mutations: number;
  fields: number;
}

/**
 * Read generation diagnostics of a schema
 * @param schema
 */
export function getSchemaDiagnostics(schema: GraphQLSchema): Array<IDiagnostic> {
  return (schema as any)[SCHEMA_DIAGNOSTICS] ?? [];
}

/**
 * Resolve the resolver instance from the module injector
 * @param injector
 * @param Class
 */
export function resolveResolverInstance(injector: any, Class: Function): any {
  if (!injector) {
    throw new Error(
      `@typeix/resty-graphql: resolver ${Class.name} needs a graphql context with an "injector", ` +
      "make sure pipeGraphQL built the context"
    );
  }
  if (!injector.has(Class)) {
    throw new Error(
      `@typeix/resty-graphql: resolver ${Class.name} is not registered, add it to a module providers array`
    );
  }
  return injector.get(Class);
}

function createFieldResolver(
  definition: ResolverDefinition,
  propertyKey: string | symbol,
  plan: ArgumentPlan,
  options: SchemaOptions
): GraphQLFieldResolver<any, any> {
  return async (parent: any, args: any, context: any, info: any) => {
    const resolved = options.instanceFor ?
      await options.instanceFor(definition, context) :
      defaultInstance(definition, context);
    const resolverName = definition.resolverClass?.name ?? "Resolver";
    const fieldName = String(info?.fieldName ?? propertyKey);
    const typeName = String(info?.parentType?.name ?? resolverName);
    return await runInTelemetrySpan(
      getTelemetry(resolved.injector) ?? getTelemetry(context?.injector),
      `graphql ${typeName}.${fieldName}`,
      {
        kind: "internal",
        attributes: {
          "graphql.type.name": typeName,
          "graphql.field.name": fieldName,
          "typeix.graphql.resolver": resolverName
        }
      },
      async () => {
        const bound = bindArguments(plan, {
          args,
          parent,
          context,
          info,
          injector: resolved.injector
        });
        return await Reflect.get(resolved.instance, propertyKey).apply(resolved.instance, bound);
      }
    );
  };
}

/**
 * Fallback used when the caller does not provide `instanceFor`, resolves from the
 * context injector which is the pre scoping behaviour
 */
function defaultInstance(definition: ResolverDefinition, context: any): ResolverInstance {
  const injector = context?.injector;
  return {injector, instance: resolveResolverInstance(injector, definition.resolverClass)};
}

function outputTypeOf(definition: ResolverDefinition, record: any, registry: TypeRegistry): GraphQLOutputType {
  const args = isObject(record.args) ? record.args : {};
  const declared = args.type ?? getDesignReturnType(definition.metadata, record.propertyKey);
  const resolved = resolveThunk(declared);
  const nullable = args.nullable === true;
  return registry.mapType(args.isArray === true ? [resolved] : resolved, nullable) as GraphQLOutputType;
}

/**
 * @since 9.0.0
 * @function
 * @name buildSchema
 *
 * @param {Array<ResolverDefinition>} definitions
 * @param {SchemaOptions} options
 * @returns {SchemaResult}
 *
 * @description
 * Build a graphql schema from resolver definitions.
 *
 * Every resolvable type is decorated with `() => Type`; reflected metadata is only
 * used when it can work, which is never the case for `Promise<T>`, `T[]`, unions
 * and interfaces.
 */
export function buildSchema(
  definitions: Array<ResolverDefinition>,
  options: SchemaOptions = {}
): SchemaResult {
  const diagnostics = new Diagnostics();
  const registry = new TypeRegistry(message => diagnostics.warn("schema", message));
  const queries: GraphQLFieldConfigMap<any, any> = {};
  const mutations: GraphQLFieldConfigMap<any, any> = {};
  let fieldCount = 0;

  for (const definition of definitions) {
    const resolverName = definition.resolverClass.name;
    for (const operation of definition.operations) {
      const record = operation.record;
      const args = isObject(record.args) ? record.args : {};
      const name = isString(args.name) && args.name.length > 0 ? args.name : String(record.propertyKey);
      const target = operation.kind === "query" ? queries : mutations;
      if (isObject(target[name])) {
        diagnostics.warn("operation", `${resolverName}.${String(record.propertyKey)}: duplicate field "${name}", skipped`);
        continue;
      }
      try {
        const plan = buildArgumentPlan(definition.resolverClass, record.propertyKey as string | symbol, registry);
        target[name] = {
          type: outputTypeOf(definition, record, registry),
          args: plan.argDefinitions,
          description: args.description,
          deprecationReason: args.deprecationReason,
          resolve: createFieldResolver(definition, record.propertyKey as string | symbol, plan, options)
        };
      } catch (e) {
        diagnostics.error("operation", `${resolverName}.${String(record.propertyKey)}: ${(e as Error).message}`);
      }
    }
    for (const record of definition.fields) {
      const args = isObject(record.args) ? record.args : {};
      const fieldName = isString(args.name) && args.name.length > 0 ? args.name : String(record.propertyKey);
      const parentClass = resolveThunk(definition.options.type);
      if (!isFunction(parentClass) || !getClassMetadataSafe(ObjectType, parentClass)) {
        diagnostics.error(
          "field",
          `${resolverName}: @ResolveField "${fieldName}" needs a @Resolver(() => ObjectType) parent type`
        );
        continue;
      }
      try {
        const plan = buildArgumentPlan(definition.resolverClass, record.propertyKey as string | symbol, registry);
        registry.registerOutput(parentClass);
        registry.registerFieldResolver(parentClass, fieldName, {
          type: outputTypeOf(definition, record, registry),
          args: plan.argDefinitions,
          description: args.description,
          deprecationReason: args.deprecationReason,
          resolve: createFieldResolver(definition, record.propertyKey as string | symbol, plan, options)
        });
        fieldCount++;
      } catch (e) {
        diagnostics.error("field", `${resolverName}.${fieldName}: ${(e as Error).message}`);
      }
    }
  }

  if (Object.keys(queries).length === 0) {
    throw new Error(
      "@typeix/resty-graphql: schema has no @Query field, a graphql schema requires a query root type"
    );
  }

  const query = new GraphQLObjectType({name: "Query", fields: queries});
  const mutation = Object.keys(mutations).length > 0 ?
    new GraphQLObjectType({name: "Mutation", fields: mutations}) :
    undefined;

  let schema: GraphQLSchema;
  try {
    schema = new GraphQLSchema({query, mutation});
  } catch (e) {
    throw new Error(`${(e as Error).message}\n${diagnostics.toString()}`);
  }

  Object.defineProperty(schema, SCHEMA_DIAGNOSTICS, {
    value: diagnostics.all,
    enumerable: false,
    configurable: true
  });

  if (options.strict !== false && !diagnostics.empty) {
    throw new Error(`@typeix/resty-graphql: schema generation produced diagnostics:\n${diagnostics.toString()}`);
  }

  return {
    schema,
    diagnostics: diagnostics.all,
    queries: Object.keys(queries).length,
    mutations: Object.keys(mutations).length,
    fields: fieldCount
  };
}
