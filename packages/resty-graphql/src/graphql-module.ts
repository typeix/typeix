import {GraphQLSchema, printSchema} from "graphql";
import {IDiagnostic} from "./diagnostics";
import {getSchemaDiagnostics} from "./schema/schema-builder";
import {SchemaOptions, buildSchema} from "./schema/schema-builder";
import {scanResolvers} from "./resolvers/resolver-scanner";

/**
 * @since 9.0.0
 * @class
 * @name GraphQLModule
 * @constructor
 *
 * @description
 * Programmatic api for schema generation.
 *
 * `pipeGraphQL` is the runtime entry point, this class exists for build time
 * artifacts, schema diffing in CI and tests.
 */
export class GraphQLModule {

  /**
   * Build a schema by walking the module graph, no server and no DI instantiation
   * @param RootModule
   * @param options
   */
  static createSchema(RootModule: Function, options?: SchemaOptions): GraphQLSchema {
    return buildSchema(scanResolvers(RootModule), options).schema;
  }

  /**
   * Print the SDL of a generated schema
   * @param RootModule
   * @param options
   */
  static printSchema(RootModule: Function, options?: SchemaOptions): string {
    return printSchema(GraphQLModule.createSchema(RootModule, options));
  }

  /**
   * Print the SDL of an existing schema
   * @param schema
   */
  static format(schema: GraphQLSchema): string {
    return printSchema(schema);
  }

  /**
   * Diagnostics attached to a generated schema
   * @param schema
   */
  static getDiagnostics(schema: GraphQLSchema): Array<IDiagnostic> {
    return getSchemaDiagnostics(schema);
  }
}
