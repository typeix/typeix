import {Injector, IProvider, SyncInjector} from "@typeix/di";
import {IMetadata} from "@typeix/metadata";
import {
  GRPC_CALL,
  GRPC_DEADLINE,
  GRPC_MESSAGE,
  GRPC_MESSAGES,
  GRPC_METADATA,
  GRPC_METADATA_VALUE,
  GRPC_METHOD
} from "../decorators/params";

/**
 * @since 9.5.0
 * @interface
 * @name CallScope
 *
 * @description
 * What a call makes available to a handler.
 *
 * Every field becomes a provider on the per call injector, which is how a parameter decorator that
 * composed `Inject(GRPC_METADATA_VALUE + "authorization")` resolves with a plain `get`.
 */
export interface CallScope {
  /** the decoded request message, for unary and server streaming */
  message?: unknown;
  /** the request stream, for client streaming and bidi */
  messages?: AsyncIterable<unknown>;
  /** incoming metadata */
  metadata: any;
  /**
   * the grpc-js call
   *
   * Typed as the unary call because the shared members - `metadata`, `cancelled`, `on` - are what a
   * handler uses through `@GrpcCall`; a streaming handler casts to its own call type, which is what
   * the decorator's parameter type is for.
   */
  call: any;
  /** the resolved rpc, with its `path` and stream pair */
  method: unknown;
  /** aborted when the call is cancelled or its deadline passes */
  deadline: AbortSignal;
}

/**
 * @since 9.5.0
 * @function
 * @name scopeProviders
 *
 * @description
 * The providers a call contributes to its injector.
 *
 * Each metadata entry gets its own token, so `@GrpcMetadataValue("x-tenant")` is
 * `Inject(GRPC_METADATA_VALUE + "x-tenant")` — the same composition `@PathParam("id")` uses, which
 * is why no argument-splicing code is needed.
 *
 * @param scope the call
 * @returns providers for the per call injector
 */
export function scopeProviders(scope: CallScope): Array<IProvider> {
  const providers: Array<IProvider> = [
    {provide: GRPC_METADATA, useValue: scope.metadata},
    {provide: GRPC_CALL, useValue: scope.call},
    {provide: GRPC_METHOD, useValue: scope.method},
    {provide: GRPC_DEADLINE, useValue: scope.deadline}
  ];
  if (scope.message !== undefined) {
    providers.push({provide: GRPC_MESSAGE, useValue: scope.message});
  }
  if (scope.messages !== undefined) {
    providers.push({provide: GRPC_MESSAGES, useValue: scope.messages});
  }
  for (const key of metadataKeys(scope.metadata)) {
    providers.push({provide: GRPC_METADATA_VALUE + key, useValue: metadataValue(scope.metadata, key)});
  }
  return providers;
}

/**
 * Every key of a metadata object.
 *
 * `Metadata#getMap()` is the documented accessor; the guard keeps this working with a plain object
 * as well, which is what a test double is.
 *
 * @param metadata the metadata
 */
function metadataKeys(metadata: any): Array<string> {
  if (metadata === null || typeof metadata !== "object") {
    return [];
  }
  if (typeof metadata.getMap === "function") {
    return Object.keys(metadata.getMap());
  }
  return Object.keys(metadata);
}

/**
 * One metadata value, as a string when it is text.
 *
 * gRPC sends a text entry as a `Buffer`; a handler written as
 * `@GrpcMetadataValue("authorization") authorization: string` should not have to decode it.
 *
 * @param metadata the metadata
 * @param key the entry
 */
function metadataValue(metadata: any, key: string): string | Buffer | undefined {
  const value = typeof metadata.get === "function" ? metadata.get(key)[0] : metadata[key];
  if (value === undefined) {
    return undefined;
  }
  return Buffer.isBuffer(value) ? value.toString("utf8") : String(value);
}

/**
 * @since 9.5.0
 * @function
 * @name parameterTokens
 *
 * @description
 * The decorated parameters of one handler, by index.
 *
 * Mirrors resty's `getMethodParams`: a parameter decorator records `{args: {token}, paramIndex}`, and
 * resolution is a straight `get`.
 *
 * @param allMetadata every metadata record of the controller
 * @param propertyKey the handler
 */
export function parameterTokens(allMetadata: Array<IMetadata>, propertyKey: string | symbol): Map<number, any> {
  const tokens = new Map<number, any>();
  for (const record of allMetadata) {
    if (record.type !== "parameter" || record.propertyKey !== propertyKey) {
      continue;
    }
    tokens.set(record.paramIndex as number, record.args?.token);
  }
  return tokens;
}

/**
 * @since 9.5.0
 * @function
 * @name resolveArguments
 *
 * @description
 * Build the argument list of a handler.
 *
 * A decorated parameter names a token provided on the call injector. An undecorated one resolves by
 * its declared type, which is how a service is injected into a handler. A metadata value or a call
 * field the client did not send resolves to `undefined` instead of failing the whole call — the same
 * choice `@FrameHeader` makes.
 *
 * @param injector the per call injector
 * @param allMetadata the controller metadata
 * @param propertyKey the handler
 * @returns the arguments, in declaration order
 */
export function resolveArguments(
  injector: SyncInjector | Injector,
  allMetadata: Array<IMetadata>,
  propertyKey: string | symbol
): Array<any> {
  const declared: Array<any> = allMetadata.find(record =>
    record.propertyKey === propertyKey && record.metadataKey === "design:paramtypes"
  )?.args?.slice() ?? [];
  const tokens = parameterTokens(allMetadata, propertyKey);
  const count = Math.max(declared.length, tokens.size === 0 ? 0 : Math.max(...tokens.keys()) + 1);
  const args: Array<any> = [];
  for (let index = 0; index < count; index++) {
    const token = tokens.get(index) ?? declared[index];
    args.push(resolveOne(injector, token));
  }
  return args;
}

/**
 * Resolve one argument.
 * @param injector the per call injector
 * @param token the token, or a type
 */
function resolveOne(injector: SyncInjector | Injector, token: any): any {
  if (typeof token === "string" && token.startsWith(GRPC_METADATA_VALUE)) {
    return injector.has(token) ? injector.get(token) : undefined;
  }
  return injector.get(token);
}
