import {decode, deserializerOf} from "./decode";
import {KafkaError} from "../transport/types";

describe("deserializerOf", () => {

  it("should decode json by default", () => {
    expect(deserializerOf()(Buffer.from('{"a":1}'), {topic: "t", partition: 0, offset: "0"})).toEqual({a: 1});
  });

  it("should keep a null payload null", () => {
    /** a tombstone is a delete marker, not a decode failure */
    expect(deserializerOf()(null, {topic: "t", partition: 0, offset: "0"})).toBeNull();
  });

  it("should return bytes for the buffer mode", () => {
    const value = Buffer.from("raw");
    expect(deserializerOf("buffer")(value, {topic: "t", partition: 0, offset: "0"})).toBe(value);
  });

  it("should use a custom decoder as it is", () => {
    const custom = () => "custom";
    expect(deserializerOf(custom)(Buffer.from("x"), {topic: "t", partition: 0, offset: "0"})).toBe("custom");
  });

  it("should mark a json failure as not retryable", () => {
    /** the same bytes fail again, so it belongs on the dead-letter topic */
    try {
      deserializerOf()(Buffer.from("{oops"), {topic: "orders", partition: 2, offset: "7"});
      throw new Error("expected a decode failure");
    } catch (error) {
      expect(error).toBeInstanceOf(KafkaError);
      expect((error as KafkaError).retryable).toBe(false);
      expect((error as KafkaError).message).toContain("orders/2@7");
    }
  });
});

describe("decode", () => {

  it("should pass the value through the decoder", () => {
    expect(decode(deserializerOf(), Buffer.from("[1,2]"), {topic: "t", partition: 0, offset: "0"})).toEqual([1, 2]);
  });

  it("should keep a KafkaError from the decoder", () => {
    const thrown = new KafkaError("already precise", false);
    try {
      decode(() => {
        throw thrown;
      }, Buffer.from("x"), {topic: "t", partition: 0, offset: "0"});
      throw new Error("expected the decoder error");
    } catch (error) {
      expect(error).toBe(thrown);
    }
  });

  it("should wrap an untyped decoder error as not retryable", () => {
    try {
      decode(() => {
        throw new Error("boom");
      }, Buffer.from("x"), {topic: "t", partition: 3, offset: "9"});
      throw new Error("expected a wrapped error");
    } catch (error) {
      expect(error).toBeInstanceOf(KafkaError);
      expect((error as KafkaError).retryable).toBe(false);
      expect((error as KafkaError).message).toContain("t/3@9");
    }
  });
});
