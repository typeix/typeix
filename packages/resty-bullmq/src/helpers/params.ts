import {Injector, IProvider, SyncInjector} from "@typeix/resty";
import {IMetadata} from "@typeix/metadata";
import {
  JOB_ATTEMPT,
  JOB_CONTEXT,
  JOB_DATA,
  JOB_FAILURE,
  JOB_ID,
  JOB_NAME,
  JOB_QUEUE,
  JOB_TIMESTAMP,
  BullMQJobContext
} from "../decorators/params";
import {BullMQJob} from "../transport/types";

/**
 * Every token this package injects, so argument resolution can tell a job value from a service.
 */
const BULLMQ_TOKEN_PREFIX = "@typeix:bullmq:";

/**
 * @since 9.8.0
 * @interface
 * @name JobScope
 *
 * @description
 * What one dispatch makes available to a handler.
 */
export interface JobScope {
  /** the job */
  job: BullMQJob;
  /** the handle a handler acts through */
  context: BullMQJobContext;
  /** the failure an `@OnJobError` hook is observing */
  failure?: unknown;
}

/**
 * @since 9.8.0
 * @function
 * @name parameterTokens
 *
 * @description
 * The decorated parameters of one handler, by index.
 *
 * Same shape resty's `getMethodParams` reads: a parameter decorator records `{args: {token},
 * paramIndex}`, so resolution is a lookup, not a scan per job.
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
 * @since 9.8.0
 * @function
 * @name resolveArguments
 *
 * @description
 * Build the argument list of a handler.
 *
 * A `@typeix:bullmq:` token is read from the job scope; anything else resolves from the injector,
 * which is where a controller's services live. Job tokens are also published on the child injector
 * of a `scope: "job"` controller, so a provider built for the job can inject them too.
 *
 * @param injector the child injector
 * @param allMetadata the controller metadata
 * @param propertyKey the handler
 * @param scope what this dispatch provides
 * @returns the arguments, in declaration order
 */
export function resolveArguments(
  injector: SyncInjector | Injector,
  allMetadata: Array<IMetadata>,
  propertyKey: string | symbol,
  scope: JobScope
): Array<any> {
  const declared: Array<any> = allMetadata.find(record =>
    record.propertyKey === propertyKey && record.metadataKey === "design:paramtypes"
  )?.args?.slice() ?? [];
  const tokens = parameterTokens(allMetadata, propertyKey);
  const count = Math.max(declared.length, tokens.size === 0 ? 0 : Math.max(...tokens.keys()) + 1);
  const args: Array<any> = [];
  for (let index = 0; index < count; index++) {
    const token = tokens.get(index) ?? declared[index];
    args.push(typeof token === "string" && token.startsWith(BULLMQ_TOKEN_PREFIX) ?
      scopeValue(scope, token) :
      injector.get(token));
  }
  return args;
}

/**
 * The value of one BullMQ token.
 *
 * An unknown token resolves to `undefined` rather than throwing, matching the other transports.
 *
 * @param scope what this dispatch provides
 * @param token the token
 */
export function scopeValue(scope: JobScope, token: string): any {
  switch (token) {
    case JOB_DATA:
      return scope.job.data;
    case JOB_NAME:
      return scope.job.name;
    case JOB_ID:
      return scope.job.id;
    case JOB_QUEUE:
      return scope.job.queue;
    case JOB_ATTEMPT:
      return scope.job.attempt;
    case JOB_TIMESTAMP:
      return scope.job.timestamp;
    case JOB_CONTEXT:
      return scope.context;
    case JOB_FAILURE:
      return scope.failure;
    default:
      return undefined;
  }
}

/**
 * Value providers publishing the job tokens on a `scope: "job"` child injector.
 *
 * @param scope what this dispatch provides
 */
export function jobValueProviders(scope: JobScope): Array<IProvider> {
  const providers: Array<IProvider> = [
    {provide: JOB_DATA, useValue: scope.job.data},
    {provide: JOB_NAME, useValue: scope.job.name},
    {provide: JOB_ID, useValue: scope.job.id},
    {provide: JOB_QUEUE, useValue: scope.job.queue},
    {provide: JOB_ATTEMPT, useValue: scope.job.attempt},
    {provide: JOB_TIMESTAMP, useValue: scope.job.timestamp},
    {provide: JOB_CONTEXT, useValue: scope.context}
  ];
  if (scope.failure !== undefined) {
    providers.push({provide: JOB_FAILURE, useValue: scope.failure});
  }
  return providers;
}
