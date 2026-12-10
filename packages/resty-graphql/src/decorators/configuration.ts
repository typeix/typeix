import {getMetadata} from "@typeix/metadata";
import type {GraphQLServerConfig} from "../server/server";

/**
 * @since 9.6.0
 * @constant
 * @name GRAPHQL_CONFIGURATION
 *
 * @description
 * Metadata key the decorator publishes under.
 *
 * Read with `getMetadata`, which answers `undefined` when the class carries no configuration, rather
 * than `getClassMetadata`, which throws.
 */
export const GRAPHQL_CONFIGURATION = "@typeix:graphql:configuration";

/**
 * Reject a configuration that cannot work, at class definition time.
 *
 * The type system already covers the shape; this catches the values TypeScript cannot see - a negative
 * limit, a wire format that is not a string. A failure here happens at boot, next to the declaration
 * that caused it, which is the habit `@StompConfiguration` and `@GrpcConfiguration` set.
 *
 * @param config the configuration to check
 * @throws Error naming the option that is wrong
 */
function verifyConfiguration(config: GraphQLServerConfig): void {
  const fail = (option: string, problem: string): never => {
    throw new Error(`@GraphQLConfiguration: ${option} ${problem}`);
  };
  for (const option of ["maxDepth", "maxFieldCount", "maxBatchSize"] as const) {
    const value = config[option];
    if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
      fail(option, `must be a positive integer, received ${value}`);
    }
  }
  if (config.path !== undefined && (typeof config.path !== "string" || config.path === "")) {
    fail("path", `must be a non empty string, received ${JSON.stringify(config.path)}`);
  }
  for (const option of ["introspection", "sdl", "maskErrors", "includeExtensions"] as const) {
    if (config[option] !== undefined && typeof config[option] !== "boolean") {
      fail(option, `must be a boolean, received ${JSON.stringify(config[option])}`);
    }
  }
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name GraphQLConfiguration
 *
 * @description
 * Declare the GraphQL endpoint configuration on the root module.
 *
 * `pipeGraphQL(server, Application)` then takes no configuration at all, which keeps the bootstrap
 * free of transport options and puts them next to the rest of the application's declarations - the
 * same shape `@StompConfiguration`, `@GrpcConfiguration` and `@AIConfiguration` use.
 *
 * The decorator belongs on the class passed to **both** `pipeServer` and `pipeGraphQL`. Applying it
 * to a feature module has no effect, because `pipeGraphQL` only reads the root module.
 *
 * `pipeGraphQL(server, Class, config)` still accepts an explicit object. It is merged over the
 * decorator's values and wins on every key it sets, which is what makes a second mount on another
 * path, or a test that needs different limits, possible without touching the class.
 *
 * @param config endpoint and schema configuration
 * @returns `ClassDecorator`
 * @throws Error at declaration time for a value that cannot work
 *
 * @example
 * \@GraphQLConfiguration({path: "/graphql", maxDepth: 12, maskErrors: true})
 * \@RootModule({shared_providers: [], controllers: []})
 * class Application {}
 *
 * const server = createServer();
 * await pipeServer(server, Application);
 * await pipeGraphQL(server, Application);
 */
export function GraphQLConfiguration(config: GraphQLServerConfig = {}): ClassDecorator {
  if (config === null || typeof config !== "object") {
    throw new Error("@GraphQLConfiguration: configuration must be an object");
  }
  verifyConfiguration(config);
  return (target: Function): void => {
    /** copied, so a later mutation of the literal cannot change what pipeGraphQL reads at boot */
    Reflect.defineMetadata(GRAPHQL_CONFIGURATION, {...config}, target);
  };
}

/**
 * @since 9.6.0
 * @function
 * @name graphqlConfigurationOf
 *
 * @description
 * The configuration declared by `@GraphQLConfiguration`, if any.
 *
 * @param target the root module class
 * @returns the declared configuration, or `undefined` when the decorator is absent
 */
export function graphqlConfigurationOf(target: Function): GraphQLServerConfig | undefined {
  return getMetadata(GRAPHQL_CONFIGURATION, target) as GraphQLServerConfig | undefined;
}

/**
 * @since 9.6.0
 * @function
 * @name mergeGraphQLConfiguration
 *
 * @description
 * Combine the declared configuration with an explicit one.
 *
 * The explicit object wins on every key it sets. There is no nested option to merge per key:
 * `contextFactory` and `onError` are functions, and a factory from one configuration paired with an
 * `onError` from the other would be a stranger than either alone, so every key is replaced.
 *
 * @param declared configuration from `@GraphQLConfiguration`
 * @param explicit configuration passed to `pipeGraphQL`
 * @returns the effective configuration
 */
export function mergeGraphQLConfiguration(
  declared: GraphQLServerConfig | undefined,
  explicit: Partial<GraphQLServerConfig> | undefined
): Partial<GraphQLServerConfig> {
  if (declared === undefined && explicit === undefined) {
    return {};
  }
  return {...(declared ?? {}), ...(explicit ?? {})};
}
