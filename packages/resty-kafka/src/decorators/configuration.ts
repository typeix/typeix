import {getMetadata} from "@typeix/metadata";

/**
 * @since 9.6.0
 * @type
 * @name CommitStrategy
 *
 * @description
 * When an offset is committed.
 *
 * - `"after-success"` — after the handler returned, so a crash replays the record. At-least-once.
 * - `"batch-end"` — after the whole batch, so one failure replays the batch. Still at-least-once,
 *   coarser.
 * - `"manual"` — the handler calls `@KafkaContext().commitOffsets()`. At-most-once if it commits
 *   before doing the work.
 *
 * `kafkajs` auto-commits before the handler returns by default, which would make every strategy
 * above at-most-once; this package always sets `autoCommit: false` and commits explicitly.
 */
export type CommitStrategy = "after-success" | "batch-end" | "manual";

/**
 * @since 9.6.0
 * @type
 * @name Deserializer
 *
 * @description
 * Turn record bytes into the value a handler receives.
 *
 * A throw is treated as non-retryable: the same bytes fail again, so the record goes straight to the
 * dead-letter topic.
 */
export type Deserializer = (value: Buffer | null, message: {topic: string; partition: number; offset: string}) => unknown;

/**
 * @since 9.6.0
 * @interface
 * @name RetryPolicy
 *
 * @description
 * In-memory retries before a record is dead-lettered.
 *
 * This is not a broker retry and it does not block a partition forever: after `attempts` the record
 * is published to the dead-letter topic and the offset moves on.
 */
export interface RetryPolicy {
  /**
   * Retries **after** the first attempt, so `3` means up to four tries and `0` means one.
   *
   * Named for the retries and not for the tries on purpose: the first attempt always happens, and
   * `attempts: 0` reading as "no attempts at all" would be a trap.
   */
  attempts?: number;
  /** backoff between attempts, milliseconds */
  backoff?: {initial?: number; max?: number; factor?: number};
}

/**
 * @since 9.6.0
 * @interface
 * @name KafkaConfig
 *
 * @description
 * What `@KafkaConfiguration` accepts.
 */
export interface KafkaConfig {
  /** `host:port` list, required */
  brokers: Array<string>;
  /** client id, shown in broker metrics */
  clientId?: string;
  /** TLS to the broker */
  ssl?: boolean;
  /** SASL credentials */
  sasl?: {mechanism: "plain" | "scram-sha-256" | "scram-sha-512"; username: string; password: string};
  /** producer tuning */
  producer?: {acks?: number; idempotent?: boolean; timeout?: number};
  /** consumer tuning */
  consumer?: {
    sessionTimeout?: number;
    heartbeatInterval?: number;
    maxBytesPerPartition?: number;
    partitionsConsumedConcurrently?: number;
  };
  /** commit strategy, defaults to `"after-success"` */
  commit?: CommitStrategy;
  /** retry before the dead-letter topic, defaults to 3 retries, 200 ms doubling to 5 s */
  retry?: RetryPolicy;
  /**
   * Dead-letter topic.
   *
   * `true` publishes to `<topic>.dlt`; a string names one topic for every failure.
   */
  deadLetter?: boolean | string;
  /** payload decoding, defaults to `"json"` */
  deserializer?: "json" | "buffer" | Deserializer;
  /** start the consumers when the pipe runs, defaults to `true`; `false` for a readiness gate */
  autoStart?: boolean;
}

/**
 * Metadata key the configuration is published under.
 */
export const KAFKA_CONFIGURATION = "@typeix:kafka:configuration";

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name KafkaConfiguration
 *
 * @description
 * Declare the Kafka transport configuration on the root module.
 *
 * `pipeKafka(Application)` then takes no configuration, matching `@GrpcConfiguration`,
 * `@StompConfiguration` and `@SwaggerConfiguration`. Values are validated at class definition, so an
 * empty broker list or a negative attempt count fails at boot with the option named.
 *
 * @param config transport configuration
 * @returns `ClassDecorator`
 * @throws Error for a value that cannot work
 *
 * @example
 * \@KafkaConfiguration({brokers: ["localhost:9092"], clientId: "orders"})
 * \@RootModule({shared_providers: [], controllers: [OrdersController]})
 * class Application {}
 */
export function KafkaConfiguration(config: KafkaConfig): ClassDecorator {
  if (config === null || typeof config !== "object") {
    throw new Error("@KafkaConfiguration: configuration must be an object");
  }
  verifyConfiguration(config);
  return (target: Function): void => {
    Reflect.defineMetadata(KAFKA_CONFIGURATION, {...config}, target);
  };
}

/**
 * Reject a configuration that cannot work, at class definition.
 * @param config the configuration
 * @throws Error naming the option
 */
function verifyConfiguration(config: KafkaConfig): void {
  const fail = (option: string, problem: string): never => {
    throw new Error(`@KafkaConfiguration: ${option} ${problem}`);
  };
  if (!Array.isArray(config.brokers) || config.brokers.length === 0) {
    fail("brokers", "is required, e.g. [\"localhost:9092\"]");
  }
  if (config.brokers.some(broker => typeof broker !== "string" || !broker.includes(":"))) {
    fail("brokers", "must be host:port entries");
  }
  if (config.commit !== undefined && config.commit !== "after-success" && config.commit !== "batch-end" && config.commit !== "manual") {
    fail("commit", `must be "after-success", "batch-end" or "manual", received "${config.commit}"`);
  }
  const attempts = config.retry?.attempts;
  if (attempts !== undefined && (!Number.isInteger(attempts) || attempts < 0)) {
    fail("retry.attempts", `must be a non-negative integer, received ${attempts}`);
  }
  for (const option of ["sessionTimeout", "heartbeatInterval", "maxBytesPerPartition"] as const) {
    const value = config.consumer?.[option];
    if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
      fail(`consumer.${option}`, `must be a positive integer, received ${value}`);
    }
  }
  if (config.sasl !== undefined) {
    const mechanism = config.sasl.mechanism;
    if (mechanism !== "plain" && mechanism !== "scram-sha-256" && mechanism !== "scram-sha-512") {
      fail("sasl.mechanism", `must be "plain", "scram-sha-256" or "scram-sha-512", received "${mechanism}"`);
    }
  }
}

/**
 * @since 9.6.0
 * @function
 * @name kafkaConfigurationOf
 *
 * @description
 * The configuration declared by `@KafkaConfiguration`, if any.
 *
 * @param target the root module class
 */
export function kafkaConfigurationOf(target: Function): KafkaConfig | undefined {
  return getMetadata(KAFKA_CONFIGURATION, target) as KafkaConfig | undefined;
}

/**
 * @since 9.6.0
 * @function
 * @name mergeKafkaConfiguration
 *
 * @description
 * Combine the declared configuration with an explicit one, the explicit winning per key.
 *
 * `retry` and `consumer` merge per key, so an override that only widens `attempts` keeps the declared
 * backoff. `deserializer` is replaced whole, because a function and the string `"json"` are not
 * mergeable.
 *
 * @param declared configuration from `@KafkaConfiguration`
 * @param explicit configuration passed to `pipeKafka`
 */
export function mergeKafkaConfiguration(
  declared: KafkaConfig | undefined,
  explicit: Partial<KafkaConfig> | undefined
): Partial<KafkaConfig> {
  const base = declared ?? explicit;
  if (base === undefined) {
    return {};
  }
  const other = declared === undefined ? undefined : explicit;
  return {
    ...base,
    ...(other ?? {}),
    retry: {...(base.retry ?? {}), ...(other?.retry ?? {})},
    consumer: {...(base.consumer ?? {}), ...(other?.consumer ?? {})},
    producer: other?.producer ?? base.producer,
    deserializer: other?.deserializer ?? base.deserializer
  };
}
