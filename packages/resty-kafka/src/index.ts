export * from "./decorators/index";
export {
  GroupAssignment,
  /**
   * The batch handed to a batch handler.
   *
   * Exported as `KafkaBatchPayload` because `KafkaBatch` in this package is the **decorator** that
   * declares a batch handler — an explicit export would otherwise shadow the decorator, making
   * `@KafkaBatch()` impossible to import from the package root.
   */
  KafkaBatch as KafkaBatchPayload,
  KafkaConsumerSeam,
  KafkaError,
  KafkaMessage as KafkaRecord,
  KafkaProducerSeam,
  KafkaTransport,
  ConsumerRunOptions,
  TopicPartitionOffset
} from "./transport/types";
export {MemoryBroker, MemoryBrokerOptions} from "./transport/memory";
export {KafkaJsTransport, KafkaJsTransportConfig} from "./transport/kafkajs";
export {KafkaProducer, PublishOptions} from "./server/producer";
export {IKafkaLifecycle, KafkaGroup, KafkaGroupDependencies, KafkaGroupLogger} from "./server/group";
export {KafkaHandle, PipeKafkaOptions, pipeKafka} from "./server/server";
export {KafkaHealth, KafkaHealthSnapshot, KafkaGroupHealth, KafkaPartitionHealth} from "./server/health";
export {KafkaInterceptor, KafkaInterceptorContext, applyInterceptors} from "./server/interceptors";
export * from "./security/guard";
export {KafkaDefinition, KafkaHandler, getKafkaDefinitions} from "./helpers/discovery";
export {decode, deserializerOf} from "./helpers/decode";
export {DEFAULT_RETRY, RetryOutcome, isPermanent, withRetry} from "./helpers/retry";
export {expandTopics, matchesTopic, validateDefinitions, validateHandlerShape} from "./helpers/validate";
export {DEAD_LETTER_SUFFIX, deadLetterHeaders, deadLetterTopicOf, publishDeadLetter} from "./helpers/deadletter";
