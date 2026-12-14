import {SecuritySchemeObject} from "../schema/openapi-types";

/**
 * @since 9.0.0
 * @interface
 * @name DocumentOptions
 *
 * @description
 * Options used while generating an OpenAPI document
 */
export interface DocumentOptions {
  info?: {
    [key: string]: any;

    title?: string;
    version?: string;
    description?: string;
  };
  servers?: Array<{url: string; description?: string}>;
  /** OpenAPI version, defaults to 3.1.0 */
  specVersion?: "3.0.3" | "3.1.0";
  tags?: Array<{name: string; description?: string}>;
  /** document level security requirements */
  security?: Array<Record<string, Array<string>>>;
  securitySchemes?: Record<string, SecuritySchemeObject>;
  /** only document controllers in this list */
  include?: Array<Function>;
  /** never document controllers in this list */
  exclude?: Array<Function>;
  /**
   * only document routes whose path starts with one of these prefixes, matched on whole
   * segments, e.g. `/v1` matches `/v1/users` but not `/v10/users`
   */
  includePathPrefix?: string | Array<string>;
  /**
   * remove this prefix from documented paths.
   *
   * Use it with `servers: [{url: "/v2"}]` to document `/users` instead of `/v2/users`,
   * which keeps the version in one place when each version is served from its own host.
   */
  stripPathPrefix?: string;
  operationIdFactory?: (controller: string, method: string, path: string) => string;
  /** throw when the document has diagnostics instead of only reporting them */
  strict?: boolean;
  /**
   * Include routes registered by protocol pipes (`@typeix/resty-ai`, `@typeix/resty-graphql`).
   *
   * Off by default so an existing document does not gain paths until the application opts in.
   */
  includeProtocolRoutes?: boolean;
}
