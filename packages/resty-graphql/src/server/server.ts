import {printSchema} from "graphql";
import {GraphQLSchema} from "graphql";
import {
  createRouteDefinition,
  createRouteHandler,
  GET,
  Injector,
  Logger,
  ModuleInjector,
  POST,
  registerRouteDescriptors,
  RouteDescriptor,
  Router,
  SERVER_CONFIG,
  SyncModuleInjector
} from "@typeix/resty";
import {IProvider} from "@typeix/di";
import {Server} from "net";
import {buildSchema, resolveResolverInstance, SchemaOptions} from "../schema/schema-builder";
import {REQUEST_SCOPE, RequestScope, ResolverInstance, scopeOf} from "../resolvers/request-scope";
import {scanResolversFromInjector} from "../resolvers/resolver-scanner";
import {createGraphQLHandler, GraphQLHandlerConfig} from "./handler";
import {GraphQLEndpoints, GRAPHQL_HANDLER, GRAPHQL_SDL} from "./endpoints";
import {normalizePath} from "./path";
import {graphqlConfigurationOf, mergeGraphQLConfiguration} from "../decorators/configuration";

/**
 * Module injector is stored on the root module class by @typeix/resty pipeServer
 */
export const MODULE_INJECTOR = "@typeix:moduleInjector";

/**
 * @since 9.0.0
 * @interface
 * @name GraphQLServerConfig
 *
 * @description
 * Schema and http options for pipeGraphQL
 */
export interface GraphQLServerConfig extends SchemaOptions, Omit<GraphQLHandlerConfig, "schema" | "moduleInjector"> {
  /** mount path, defaults to /graphql */
  path?: string;
  /** expose the SDL on `{path}/schema.graphql`, defaults to false */
  sdl?: boolean;
}

const PIPE_STATE = new WeakMap<Function, Set<string>>();
const SCHEMAS = new WeakMap<Function, Map<string, GraphQLSchema>>();

/**
 * @since 9.0.0
 * @function
 * @name pipeGraphQL
 * @param {Server} server http/https/http2 server already piped with `pipeServer`
 * @param {Function} Class root module, carrying `@GraphQLConfiguration`
 * @param {GraphQLServerConfig} explicit configuration merged over the decorator, wins per key
 * @returns {ModuleInjector}
 *
 * @description
 * Serve a graphql endpoint on an initialized resty application.
 *
 * Must run after `await pipeServer(server, Application)`; resolvers are read from
 * the live module injector so the schema matches what dependency injection provides.
 *
 * Configuration comes from `@GraphQLConfiguration` on the root module. The third argument is
 * optional and is merged over it, so a second mount on another path or a test with different
 * limits needs neither a new class nor a change to the declared one.
 *
 * @example
 * \@GraphQLConfiguration({path: "/graphql", maxDepth: 12})
 * \@RootModule({shared_providers: [], controllers: []})
 * class Application {}
 *
 * const server = createServer();
 * await pipeServer(server, Application);
 * await pipeGraphQL(server, Application);
 * server.listen(8080);
 */
export async function pipeGraphQL(
  server: Server,
  Class: Function,
  explicit?: GraphQLServerConfig
): Promise<SyncModuleInjector | ModuleInjector> {
  if (!Reflect.has(Class, MODULE_INJECTOR)) {
    throw new Error("Rest application server must be initialized, please use await pipeServer(server, Application) first");
  }
  /** decorator values first, so the explicit argument overrides them per key */
  const config = mergeGraphQLConfiguration(graphqlConfigurationOf(Class), explicit);
  const moduleInjector: SyncModuleInjector | ModuleInjector = Reflect.get(Class, MODULE_INJECTOR);
  const injector = moduleInjector.getInjector(Class);
  const router: Router = injector.get(Router);
  const logger: Logger = injector.has(Logger) ? injector.get(Logger) : undefined;
  const base = normalizePath(config.path);
  const piped = PIPE_STATE.get(Class) ?? new Set<string>();
  if (piped.has(base)) {
    logger?.warn(`GraphQL is already piped on ${base}`);
    return moduleInjector;
  }
  piped.add(base);
  PIPE_STATE.set(Class, piped);

  const definitions = scanResolversFromInjector(moduleInjector);
  const result = buildSchema(definitions, {
    strict: config.strict,
    instanceFor: createInstanceResolver(moduleInjector)
  });
  const schemas = SCHEMAS.get(Class) ?? new Map<string, GraphQLSchema>();
  schemas.set(base, result.schema);
  SCHEMAS.set(Class, schemas);

  for (const diagnostic of result.diagnostics) {
    logger?.warn(`[resty-graphql] ${diagnostic.message}`);
  }

  const handler = createGraphQLHandler({
    schema: result.schema,
    moduleInjector,
    introspection: config.introspection,
    maxBatchSize: config.maxBatchSize,
    contextFactory: config.contextFactory,
    ui: config.ui,
    title: config.title,
    maxDepth: config.maxDepth,
    maxFieldCount: config.maxFieldCount,
    maskErrors: config.maskErrors,
    maskedMessage: config.maskedMessage,
    includeExtensions: config.includeExtensions,
    onError: config.onError
  });
  /**
   * Register through `createRouteHandler`, the same path an application controller takes, so
   * request interceptors run for the graphql endpoint. A plain handler registered with
   * `router.post(path, handler)` bypasses the pipeline entirely.
   */
  const serverConfig = injector.has(SERVER_CONFIG) ? injector.get(SERVER_CONFIG) : undefined;
  const sdl = config.sdl === true ? printSchema(result.schema) : "";
  const providers: Array<IProvider> = [
    {provide: GRAPHQL_HANDLER, useValue: handler},
    {provide: GRAPHQL_SDL, useValue: sdl}
  ];
  const descriptors: Array<RouteDescriptor> = [];
  const add = (propertyKey: "execute" | "read" | "schema", method: Function, path: string): void => {
    const definition = createRouteDefinition({name: propertyKey, decorator: method}, GraphQLEndpoints);
    definition.controller.metadata = {...definition.controller.metadata, providers};
    router[method === POST ? "post" : "get"](
      path,
      createRouteHandler(definition, serverConfig),
      injector as Injector
    );
    descriptors.push({
      ...definition,
      path,
      protocol: "graphql",
      documentation: {
        tags: ["graphql"],
        produces: [propertyKey === "schema" ? "application/graphql" : "application/json"]
      }
    });
  };
  add("execute", POST, base);
  add("read", GET, base);
  if (config.sdl === true) {
    add("schema", GET, `${base}/schema.graphql`);
  }
  registerRouteDescriptors(moduleInjector, "graphql", descriptors);
  logger?.info(
    `GraphQL.add ${base} with ${result.queries} queries, ${result.mutations} mutations, ${result.fields} field resolvers`
  );
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : undefined;
  logger?.info(`GraphQL endpoint available at http://localhost:${port ?? 8080}${base}`);
  return moduleInjector;
}

/**
 * Resolve a resolver instance according to its scope.
 *
 * Singleton resolvers come from the module injector, request scoped ones from the child
 * injector the handler created for this request. Services stay module scoped in both cases.
 *
 * @param moduleInjector
 */
function createInstanceResolver(moduleInjector: any) {
  return async (definition: any, context: any): Promise<ResolverInstance> => {
    if (scopeOf(definition) === "singleton") {
      const injector = moduleInjector.getInjector(definition.module);
      return {
        injector,
        instance: resolveResolverInstance(injector, definition.resolverClass)
      };
    }
    const scope: RequestScope | undefined = context?.[REQUEST_SCOPE];
    if (!scope) {
      /**
       * No scope means the caller used the schema outside the handler, fall back to the
       * module injector so a schema is still usable in tests
       */
      const injector = moduleInjector.getInjector(definition.module);
      return {
        injector,
        instance: resolveResolverInstance(injector, definition.resolverClass)
      };
    }
    return scope.instanceOf(definition);
  };
}

/**
 * Schema generated by pipeGraphQL for a root module
 * @param Class root module
 * @param base mount path
 */
export function getGraphQLSchema(Class: Function, base = "/graphql"): GraphQLSchema | undefined {
  return SCHEMAS.get(Class)?.get(normalizePath(base));
}
