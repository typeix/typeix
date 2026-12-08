import {Injector, SyncInjector} from "@typeix/di";
import {IMetadata} from "@typeix/metadata";
import {
  KAFKA_BATCH,
  KAFKA_BODY,
  KAFKA_CONTEXT,
  KAFKA_FAILURE,
  KAFKA_HEADER,
  KAFKA_HEADERS,
  KAFKA_KEY,
  KAFKA_MESSAGE,
  KAFKA_OFFSET,
  KAFKA_PARTITION,
  KAFKA_TIMESTAMP,
  KafkaContext
} from "../decorators/params";
import {KafkaBatch, KafkaMessage} from "../transport/types";

/**
 * Every token this package injects, so argument resolution can tell a record value from a service.
 */
const KAFKA_TOKEN_PREFIX = "@typeix:kafka:";

/**
 * @since 9.6.0
 * @interface
 * @name RecordScope
 *
 * @description
 * What one dispatch makes available to a handler.
 *
 * A batch handler has a `batch` and no `body`; a single-record handler has a `body` and no `batch`.
 * The tokens that describe a single record resolve from `message`, which for a batch is its **last**
 * record — the one whose offset the batch commits.
 */
export interface RecordScope {
  /** the record, or the last record of the batch */
  message: KafkaMessage;
  /** the whole batch, for a batch handler */
  batch?: KafkaBatch;
  /** the decoded body, for a single-record handler */
  body?: unknown;
  /** the failure an `@OnKafkaError` hook is observing */
  failure?: unknown;
  /** the handle a handler acts through */
  context: KafkaContext;
}

/**
 * @since 9.6.0
 * @function
 * @name parameterTokens
 *
 * @description
 * The decorated parameters of one handler, by index.
 *
 * Same shape resty's `getMethodParams` reads: a parameter decorator records `{args: {token},
 * paramIndex}`, so resolution is a lookup, not a scan per record.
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
 * @since 9.6.0
 * @function
 * @name tokenNamesOf
 *
 * @description
 * The tokens used by every handler, keyed by property.
 *
 * A flat `{propertyKey: [token, …]}` map, which is what {@link validateHandlerShape} compares a
 * handler's batch mode against.
 *
 * @param allMetadata every metadata record of the controller
 */
export function tokenNamesOf(allMetadata: Array<IMetadata>): Map<string, Array<string>> {
  const names = new Map<string, Array<string>>();
  for (const record of allMetadata) {
    if (record.type !== "parameter") {
      continue;
    }
    const token = record.args?.token;
    if (typeof token !== "string") {
      continue;
    }
    const property = String(record.propertyKey);
    names.set(property, [...(names.get(property) ?? []), token]);
  }
  return names;
}

/**
 * @since 9.6.0
 * @function
 * @name resolveArguments
 *
 * @description
 * Build the argument list of a handler.
 *
 * A `@typeix:kafka:` token is read from the record scope; anything else resolves from the **partition
 * injector**, which is where a controller's services live. That split is the reason a Kafka
 * controller costs one injector per partition rather than one per record: the record values are
 * plain numbers and strings, so they need no injector at all.
 *
 * @param injector the partition injector
 * @param allMetadata the controller metadata
 * @param propertyKey the handler
 * @param scope what this dispatch provides
 * @returns the arguments, in declaration order
 */
export function resolveArguments(
  injector: SyncInjector | Injector,
  allMetadata: Array<IMetadata>,
  propertyKey: string | symbol,
  scope: RecordScope
): Array<any> {
  const declared: Array<any> = allMetadata.find(record =>
    record.propertyKey === propertyKey && record.metadataKey === "design:paramtypes"
  )?.args?.slice() ?? [];
  const tokens = parameterTokens(allMetadata, propertyKey);
  const count = Math.max(declared.length, tokens.size === 0 ? 0 : Math.max(...tokens.keys()) + 1);
  const args: Array<any> = [];
  for (let index = 0; index < count; index++) {
    const token = tokens.get(index) ?? declared[index];
    args.push(typeof token === "string" && token.startsWith(KAFKA_TOKEN_PREFIX) ?
      scopeValue(scope, token) :
      injector.get(token));
  }
  return args;
}

/**
 * The value of one Kafka token.
 *
 * An unknown token resolves to `undefined` rather than throwing: a header the producer did not send
 * is a normal case, and a handler that declares it should see `undefined`, not a failed dispatch.
 *
 * @param scope what this dispatch provides
 * @param token the token
 */
export function scopeValue(scope: RecordScope, token: string): any {
  switch (token) {
    case KAFKA_BODY:
      return scope.body;
    case KAFKA_BATCH:
      return scope.batch;
    case KAFKA_MESSAGE:
      return scope.message;
    case KAFKA_KEY:
      return scope.message.key === null ? undefined : scope.message.key.toString("utf8");
    case KAFKA_HEADERS:
      return headersOf(scope.message);
    case KAFKA_PARTITION:
      return scope.message.partition;
    case KAFKA_OFFSET:
      return scope.message.offset;
    case KAFKA_TIMESTAMP:
      return scope.message.timestamp;
    case KAFKA_CONTEXT:
      return scope.context;
    case KAFKA_FAILURE:
      return scope.failure;
    default:
      return token.startsWith(KAFKA_HEADER) ? headersOf(scope.message)[token.slice(KAFKA_HEADER.length)] : undefined;
  }
}

/**
 * Every header of a record, first value winning for a repeated one.
 *
 * A repeated header would otherwise arrive as an array and force every handler to normalise it.
 *
 * @param message the record
 */
export function headersOf(message: KafkaMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(message.headers ?? {})) {
    if (value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      headers[name] = value.length === 0 ? "" : String(value[0]);
      continue;
    }
    headers[name] = Buffer.isBuffer(value) ? value.toString("utf8") : String(value);
  }
  return headers;
}
