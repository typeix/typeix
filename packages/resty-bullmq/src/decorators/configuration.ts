import type {JobsOptions} from "bullmq";
import {getMetadata} from "@typeix/metadata";

/**
 * @since 9.8.0
 * @type
 * @name QueueJobOptions
 *
 * @description
 * Per-job options, the `JobsOptions` of BullMQ.
 */
export type QueueJobOptions = JobsOptions;

/**
 * @since 9.8.0
 * @interface
 * @name BullMQConfig
 *
 * @description
 * What `@BullMQConfiguration` accepts.
 */
export interface BullMQConfig {
  /**
   * BullMQ connection: a connection options object (`{host, port, db, password, tls, url}`), a
   * Redis URL string, or an already built Redis client.
   */
  connection: any;
  /** key prefix shared by every queue and worker, e.g. `"myapp"` */
  prefix?: string;
  /** default job options applied to jobs added through `QueueProducer` */
  defaultJobOptions?: QueueJobOptions;
  /** default worker concurrency when a controller does not declare one, defaults to `1` */
  concurrency?: number;
  /** start the workers when the pipe runs, defaults to `true`; `false` for a readiness gate */
  autoStart?: boolean;
}

/**
 * Metadata key the configuration is published under.
 */
export const BULLMQ_CONFIGURATION = "@typeix:bullmq:configuration";

/**
 * @since 9.8.0
 * @function
 * @name validateBullMQConfiguration
 *
 * @description
 * Reject a configuration that cannot work, at class definition or at pipe time.
 *
 * @param config the configuration
 * @param requireConnection whether a connection must be present (false when the pipe is given a transport)
 * @throws Error naming the option
 */
export function validateBullMQConfiguration(config: Partial<BullMQConfig>, requireConnection = true): void {
  if (config === null || typeof config !== "object") {
    throw new Error("@BullMQConfiguration: configuration must be an object");
  }
  if (requireConnection && (config.connection === undefined || config.connection === null || config.connection === "")) {
    throw new Error("@BullMQConfiguration: connection is required, e.g. {host: \"localhost\", port: 6379}");
  }
  if (config.connection !== undefined && config.connection !== null && config.connection !== "" &&
    typeof config.connection !== "object" && typeof config.connection !== "string") {
    throw new Error("@BullMQConfiguration: connection must be an object, a URL string or a Redis client");
  }
  if (config.prefix !== undefined && (typeof config.prefix !== "string" || config.prefix === "")) {
    throw new Error("@BullMQConfiguration: prefix must be a non-empty string");
  }
  if (config.concurrency !== undefined && (!Number.isInteger(config.concurrency) || config.concurrency <= 0)) {
    throw new Error(`@BullMQConfiguration: concurrency must be a positive integer, received ${config.concurrency}`);
  }
  if (config.autoStart !== undefined && typeof config.autoStart !== "boolean") {
    throw new Error("@BullMQConfiguration: autoStart must be a boolean");
  }
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name BullMQConfiguration
 *
 * @description
 * Declare the BullMQ connection and worker defaults on the root module.
 *
 * Values are validated at class definition, so a missing connection or a non-positive concurrency
 * fails at boot with the option named.
 *
 * @param config transport configuration
 * @returns `ClassDecorator`
 * @throws Error for a value that cannot work
 *
 * @example
 * \@BullMQConfiguration({connection: {host: "localhost", port: 6379}, prefix: "orders"})
 * \@RootModule({shared_providers: [], controllers: [EmailsController]})
 * class Application {}
 */
export function BullMQConfiguration(config: BullMQConfig): ClassDecorator {
  validateBullMQConfiguration(config);
  return (target: Function): void => {
    Reflect.defineMetadata(BULLMQ_CONFIGURATION, {
      ...config,
      defaultJobOptions: {...(config.defaultJobOptions ?? {})}
    }, target);
  };
}

/**
 * @since 9.8.0
 * @function
 * @name bullmqConfigurationOf
 *
 * @description
 * The configuration declared by `@BullMQConfiguration`, if any.
 *
 * @param target the root module class
 */
export function bullmqConfigurationOf(target: Function): BullMQConfig | undefined {
  return getMetadata(BULLMQ_CONFIGURATION, target) as BullMQConfig | undefined;
}

/**
 * @since 9.8.0
 * @function
 * @name mergeBullMQConfiguration
 *
 * @description
 * Combine the declared configuration with an explicit one, the explicit winning per key.
 *
 * `defaultJobOptions` merge one level, so an override that only sets `attempts` keeps the declared
 * `backoff`.
 *
 * @param declared configuration from `@BullMQConfiguration`
 * @param explicit configuration passed to `pipeBullMQ`
 */
export function mergeBullMQConfiguration(
  declared: BullMQConfig | undefined,
  explicit: Partial<BullMQConfig> | undefined
): Partial<BullMQConfig> {
  const base: Partial<BullMQConfig> = declared ?? {};
  const other: Partial<BullMQConfig> = explicit ?? {};
  return {
    ...base,
    ...other,
    defaultJobOptions: {
      ...(base.defaultJobOptions ?? {}),
      ...(other.defaultJobOptions ?? {})
    }
  };
}
