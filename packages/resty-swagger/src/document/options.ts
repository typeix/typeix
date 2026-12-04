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
    title?: string;
    version?: string;
    description?: string;
    [key: string]: any;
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
  operationIdFactory?: (controller: string, method: string, path: string) => string;
  /** throw when the document has diagnostics instead of only reporting them */
  strict?: boolean;
}
