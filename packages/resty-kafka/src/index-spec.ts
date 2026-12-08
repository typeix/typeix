import * as api from "./index";

/**
 * The package root is what a consumer imports, and a barrel can silently shadow a decorator with a
 * type of the same name: an explicit named export wins over `export *`. `@KafkaBatch()` was
 * unreachable from `@typeix/resty-kafka` for exactly that reason, which no deep-import spec could see.
 */
describe("public barrel", () => {

  it("should export the KafkaBatch decorator as a function", () => {
    /** a handler declares `@KafkaBatch()`, so the name must be the decorator, not the value type */
    expect(typeof (api as any).KafkaBatch).toBe("function");
  });

  it("should export the batch value type under its own name", () => {
    /**
     * Types are erased at runtime, so the presence of the name is checked by the compiler: this
     * assignment fails to build if `KafkaBatchPayload` is not exported.
     */
    const payload: api.KafkaBatchPayload | undefined = undefined;
    expect(payload).toBeUndefined();
  });

  it("should export every decorator the documentation names", () => {
    for (const name of [
      "KafkaController", "Topic", "OnKafkaError", "KafkaConfiguration",
      "KafkaBody", "KafkaBatch", "KafkaMessage", "KafkaKey", "KafkaHeaders", "KafkaHeader",
      "KafkaPartition", "KafkaOffset", "KafkaTimestamp", "KafkaContextParam", "KafkaFailure"
    ]) {
      expect(typeof (api as any)[name]).toBe("function");
    }
  });

  it("should export the runtime entry points the documentation names", () => {
    for (const name of [
      "pipeKafka", "KafkaProducer", "KafkaHealth", "MemoryBroker", "KafkaJsTransport",
      "KafkaError", "guard", "guardsFrom", "buildGuard", "credentialOf", "guardScope"
    ]) {
      expect((api as any)[name]).toBeDefined();
    }
  });
});
