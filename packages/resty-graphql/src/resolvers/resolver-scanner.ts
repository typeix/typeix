import {getClassMetadata, IMetadata} from "@typeix/metadata";
import {Module as TypeixModule} from "@typeix/modules";
import {IProvider, verifyProviders} from "@typeix/di";
import {isDefined, isFunction} from "@typeix/utils";
import {ResolveField, Resolver, Query, Mutation, ResolverOptions} from "../decorators/resolvers";
import {getTargetMetadata} from "../helpers/metadata";

/**
 * @since 9.0.0
 * @interface
 * @name ResolverDefinition
 *
 * @description
 * A resolver class and its graphql operations, shared by both scanners
 */
export interface ResolverDefinition {
  provider: IProvider;
  /** module that declares the resolver, its injector owns the resolver instance */
  module: Function;
  resolverClass: Function;
  metadata: Array<IMetadata>;
  options: ResolverOptions & {type?: () => any};
  operations: Array<{kind: "query" | "mutation"; record: IMetadata}>;
  fields: Array<IMetadata>;
}

const OPERATIONS: Array<{kind: "query" | "mutation"; decorator: Function}> = [
  {kind: "query", decorator: Query},
  {kind: "mutation", decorator: Mutation}
];

/**
 * Build a definition from a provider, returns undefined for non resolvers
 * @param provider
 */
function toDefinition(provider: IProvider, module: Function): ResolverDefinition | undefined {
  const resolverClass = provider.useClass ?? provider.provide;
  const metadata = getTargetMetadata(resolverClass);
  const resolverRecord = metadata.find(item => item.decorator === Resolver && item.type === "constructor");
  if (!resolverRecord) {
    return undefined;
  }
  const operations: Array<{kind: "query" | "mutation"; record: IMetadata}> = [];
  for (const operation of OPERATIONS) {
    for (const record of metadata) {
      if (record.decorator === operation.decorator && record.type === "method") {
        operations.push({kind: operation.kind, record});
      }
    }
  }
  return {
    provider,
    module,
    resolverClass,
    metadata,
    options: resolverRecord.args ?? {},
    operations,
    fields: metadata.filter(item => item.decorator === ResolveField && item.type === "method")
  };
}

function collect(providers: Array<any>, module: Function): Array<ResolverDefinition> {
  const result: Array<ResolverDefinition> = [];
  for (const provider of verifyProviders(providers)) {
    const definition = toDefinition(provider, module);
    if (definition) {
      result.push(definition);
    }
  }
  return result;
}

/**
 * Collect resolvers by walking an application module graph, no server needed
 *
 * Resolvers are looked up in `providers` and in `controllers`, `providers` is the
 * recommended home because a resolver is not a routed controller.
 *
 * @param RootModule
 */
export function scanResolvers(RootModule: Function): Array<ResolverDefinition> {
  const result: Array<ResolverDefinition> = [];
  const visited = new Set<Function>();
  const walk = (moduleClass: Function): void => {
    if (!isDefined(moduleClass) || visited.has(moduleClass)) {
      return;
    }
    visited.add(moduleClass);
    const metadata = getClassMetadata(TypeixModule, moduleClass)?.args;
    if (!metadata) {
      return;
    }
    result.push(...collect([...(metadata.providers ?? []), ...(metadata.controllers ?? [])], moduleClass));
    for (const imported of verifyProviders(metadata.imports ?? [])) {
      const importedClass = imported.provide ?? imported.useClass;
      if (isFunction(importedClass)) {
        walk(importedClass);
      }
    }
  };
  walk(RootModule);
  return result;
}

/**
 * Collect resolvers from a booted application, so the schema matches the live injector
 * @param moduleInjector
 */
export function scanResolversFromInjector(moduleInjector: {getAllMetadata(): Map<any, any>}): Array<ResolverDefinition> {
  const result: Array<ResolverDefinition> = [];
  for (const [moduleClass, metadata] of moduleInjector.getAllMetadata()) {
    result.push(...collect([...(metadata.providers ?? []), ...(metadata.controllers ?? [])], moduleClass));
  }
  return result;
}
