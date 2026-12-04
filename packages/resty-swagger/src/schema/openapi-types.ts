/**
 * Minimal subset of the OpenAPI 3.1 specification used by this package.
 *
 * Kept hand written on purpose: the document is produced from decorator
 * metadata, so the generator must not depend on a spec model that can drift
 * from what is emitted.
 */

export interface ReferenceObject {
  $ref: string;
}

export interface SchemaObject {
  [key: string]: any;

  type?: string;
  format?: string;
  title?: string;
  description?: string;
  default?: any;
  example?: any;
  nullable?: boolean;
  enum?: Array<string | number>;
  items?: SchemaObject | ReferenceObject;
  properties?: Record<string, SchemaObject | ReferenceObject>;
  required?: Array<string>;
  additionalProperties?: boolean | SchemaObject | ReferenceObject;
  allOf?: Array<SchemaObject | ReferenceObject>;
  oneOf?: Array<SchemaObject | ReferenceObject>;
  anyOf?: Array<SchemaObject | ReferenceObject>;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}

export interface ParameterObject {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  description?: string;
  required?: boolean;
  deprecated?: boolean;
  allowEmptyValue?: boolean;
  schema?: SchemaObject | ReferenceObject;
  example?: any;
  examples?: Record<string, any>;
}

export interface MediaTypeObject {
  schema?: SchemaObject | ReferenceObject;
  example?: any;
  examples?: Record<string, any>;
}

export interface RequestBodyObject {
  description?: string;
  required?: boolean;
  content: Record<string, MediaTypeObject>;
}

export interface ResponseObject {
  description: string;
  headers?: Record<string, any>;
  content?: Record<string, MediaTypeObject>;
}

export interface OperationObject {
  [key: string]: any;

  tags?: Array<string>;
  summary?: string;
  description?: string;
  operationId?: string;
  deprecated?: boolean;
  parameters?: Array<ParameterObject>;
  requestBody?: RequestBodyObject;
  responses: Record<string, ResponseObject>;
  security?: Array<Record<string, Array<string>>>;
}

export interface PathItemObject {
  [method: string]: OperationObject;
}

export interface SecuritySchemeObject {
  [key: string]: any;

  type: string;
  description?: string;
  scheme?: string;
  bearerFormat?: string;
  name?: string;
  in?: string;
  flows?: any;
  openIdConnectUrl?: string;
}

export interface OpenApiDocument {
  [key: string]: any;

  openapi: string;
  info: {
    [key: string]: any;

    title: string;
    version: string;
    description?: string;
  };
  servers?: Array<{url: string; description?: string}>;
  tags?: Array<{name: string; description?: string}>;
  paths: Record<string, PathItemObject>;
  components?: {
    [key: string]: any;

    schemas?: Record<string, SchemaObject | ReferenceObject>;
    securitySchemes?: Record<string, SecuritySchemeObject>;
  };
  security?: Array<Record<string, Array<string>>>;
}
