import {resolve} from "path";
import {loadSync, Options, PackageDefinition} from "@grpc/proto-loader";

/**
 * @since 9.5.0
 * @interface
 * @name GrpcLoaderOptions
 *
 * @description
 * Options forwarded to `@grpc/proto-loader`.
 *
 * The defaults differ from proto-loader on purpose, and each one is a decision rather than a taste:
 *
 * | Option | Default here | Why |
 * |---|---|---|
 * | `keepCase` | `true` | the field name in the proto is what the client sees; camel-casing silently renames every field |
 * | `longs` | `String` | a `Long` object serializes to `{low, high, unsigned}` in JSON, which no client expects |
 * | `enums` | `String` | the proto name is what a caller reads in a log |
 * | `defaults` | `true` | an absent scalar arrives as `0`, not `undefined`, matching proto3 |
 * | `oneofs` | `true` | the selected field name is available without a second look |
 */
export type GrpcLoaderOptions = Options;

/**
 * Default loader options, documented on {@link GrpcLoaderOptions}.
 */
export const DEFAULT_LOADER_OPTIONS: GrpcLoaderOptions = {
  keepCase: true,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true
};

/**
 * @since 9.5.0
 * @interface
 * @name GrpcServiceDescriptor
 *
 * @description
 * One service from a loaded proto, as this package needs it.
 *
 * `requestStream` and `responseStream` come straight from the proto, which is what makes boot-time
 * validation possible: a `@Unary()` on a streaming rpc is provably wrong before the port opens.
 */
export interface GrpcServiceDescriptor {
  /** fully qualified service name, e.g. `hello.HelloService` */
  service: string;
  /** every rpc of the service, keyed by the name the proto declares */
  methods: Map<string, GrpcMethodDescriptor>;
}

/**
 * @since 9.5.0
 * @interface
 * @name GrpcMethodDescriptor
 *
 * @description
 * One rpc of a service.
 */
export interface GrpcMethodDescriptor {
  /** name as declared in the proto, e.g. `SayHello` */
  name: string;
  /** name proto-loader exposes on the implementation object, e.g. `say_hello` with `keepCase` */
  originalName: string;
  /** whether the request is a stream */
  requestStream: boolean;
  /** whether the response is a stream */
  responseStream: boolean;
  /** canonical item type, when the loader provides it */
  requestType?: unknown;
  /** canonical item type, when the loader provides it */
  responseType?: unknown;
}

/**
 * @since 9.5.0
 * @interface
 * @name LoadedProtos
 *
 * @description
 * Everything a boot needs from the proto files.
 */
export interface LoadedProtos {
  /** the package definition proto-loader produced */
  definition: PackageDefinition;
  /** services by fully qualified name */
  services: Map<string, GrpcServiceDescriptor>;
  /** the files that were loaded, for error messages */
  files: Array<string>;
}

/**
 * @since 9.5.0
 * @class
 * @name GrpcProtoError
 * @constructor
 *
 * @description
 * A proto set that cannot be used.
 */
export class GrpcProtoError extends Error {
  /**
   * @param message what is wrong
   */
  constructor(message: string) {
    super(message);
    this.name = "GrpcProtoError";
  }
}

/**
 * @since 9.5.0
 * @function
 * @name resolveProtoFiles
 *
 * @description
 * Expand the configured globs into a file list.
 *
 * Node's own `fs.globSync` is used rather than a glob dependency: the pattern support it has
 * (`*`, `**`, `?`, `[...]`) covers proto layouts, and one fewer transitive package is one fewer
 * thing to audit.
 *
 * @param protoPath a glob, or a list of them
 * @param cwd directory the globs are resolved from
 * @returns absolute file paths, sorted for a deterministic order
 * @throws GrpcProtoError when nothing matches
 */
export function resolveProtoFiles(protoPath: string | Array<string>, cwd: string = process.cwd()): Array<string> {
  const patterns = Array.isArray(protoPath) ? protoPath : [protoPath];
  const files = new Set<string>();
  for (const pattern of patterns) {
    for (const match of globSync(resolve(cwd, pattern))) {
      files.add(match);
    }
  }
  if (files.size === 0) {
    throw new GrpcProtoError(
      `@GrpcConfiguration: protoPath matched no files: ${JSON.stringify(patterns)}`
    );
  }
  return [...files].sort();
}

/**
 * Expand one glob relative to `cwd`.
 *
 * `fs.globSync` exists from Node 22; the fallback keeps the function usable on an older runtime
 * instead of throwing a `TypeError` that hides the real problem.
 *
 * @param pattern absolute glob
 */
function globSync(pattern: string): Array<string> {
  const fs = require("node:fs");
  if (typeof fs.globSync === "function") {
    return fs.globSync(pattern) as Array<string>;
  }
  /** a literal path, for the fallback: no wildcard support, but a usable single file */
  return fs.existsSync(pattern) ? [pattern] : [];
}

/**
 * @since 9.5.0
 * @function
 * @name loadProtos
 *
 * @description
 * Load the proto files and index their services.
 *
 * Called **once** at boot. Every later lookup - validation, binding, reflection - reads the index,
 * so a request never touches the filesystem or the loader.
 *
 * @param protoPath a glob, or a list of them
 * @param options loader options
 * @param cwd directory the globs are resolved from
 * @returns the package definition and the service index
 * @throws GrpcProtoError when nothing matches or the loader rejects a file
 */
export function loadProtos(
  protoPath: string | Array<string>,
  options: GrpcLoaderOptions = {},
  cwd: string = process.cwd()
): LoadedProtos {
  const files = resolveProtoFiles(protoPath, cwd);
  let definition: PackageDefinition;
  try {
    definition = loadSync(files, {...DEFAULT_LOADER_OPTIONS, ...options});
  } catch (error) {
    throw new GrpcProtoError(`@GrpcConfiguration: proto files could not be loaded: ${(error as Error).message}`);
  }
  return {definition, services: indexServices(definition), files};
}

/**
 * Build the service index from a package definition.
 *
 * proto-loader puts two kinds of entry in the same map: a **service** is a plain object of rpc name
 * to method definition, while a **message type** carries `format`/`type`/`serialize`. The presence
 * of `path` and `requestStream` on the values is what distinguishes the two - a message entry has
 * neither.
 *
 * @param definition the package definition
 */
export function indexServices(definition: PackageDefinition): Map<string, GrpcServiceDescriptor> {
  const services = new Map<string, GrpcServiceDescriptor>();
  for (const [service, entry] of Object.entries(definition)) {
    const methods = entry as unknown as Record<string, any>;
    if (methods === null || typeof methods !== "object") {
      continue;
    }
    const entries = Object.entries(methods);
    const isService = entries.length > 0 && entries.every(([, method]) =>
      method !== null && typeof method === "object" &&
      typeof method.requestStream === "boolean" && typeof method.responseStream === "boolean"
    );
    if (!isService) {
      continue;
    }
    const index = new Map<string, GrpcMethodDescriptor>();
    for (const [key, method] of entries) {
      index.set(key, {
        name: key,
        originalName: method.originalName ?? key,
        requestStream: method.requestStream === true,
        responseStream: method.responseStream === true,
        requestType: method.requestType,
        responseType: method.responseType
      });
    }
    services.set(service, {service, methods: index});
  }
  return services;
}

/**
 * @since 9.5.0
 * @function
 * @name describeMethods
 *
 * @description
 * The rpc names of a service, for an error message.
 *
 * @param descriptor the service
 */
export function describeMethods(descriptor: GrpcServiceDescriptor): string {
  return [...descriptor.methods.values()].map(item => item.name).join(", ");
}

