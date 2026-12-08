import {DEFAULT_RETRY, isPermanent, withRetry} from "./retry";
import {KafkaError} from "../transport/types";

/** a sleep that records the delays instead of waiting */
function recorder(): {delays: Array<number>; sleep: (ms: number) => Promise<void>} {
  const delays: Array<number> = [];
  return {
    delays,
    sleep: async (ms: number) => {
      delays.push(ms);
    }
  };
}

describe("isPermanent", () => {

  it("should be true only for a non-retryable KafkaError", () => {
    expect(isPermanent(new KafkaError("decode", false))).toBe(true);
    expect(isPermanent(new KafkaError("transient"))).toBe(false);
    expect(isPermanent(new Error("anything else"))).toBe(false);
    expect(isPermanent("a string")).toBe(false);
  });
});

describe("withRetry", () => {

  it("should return first time when the handler succeeds", async () => {
    const {delays, sleep} = recorder();
    const outcome = await withRetry(undefined, async () => "ok", sleep);
    expect(outcome).toEqual({ok: true, value: "ok", attempts: 1});
    expect(delays).toEqual([]);
  });

  it("should retry a transient failure and record the backoff", async () => {
    const {delays, sleep} = recorder();
    let calls = 0;
    const outcome = await withRetry({attempts: 3}, async () => {
      calls++;
      if (calls < 3) {
        throw new Error("transient");
      }
      return "ok";
    }, sleep);
    expect(outcome.ok).toBe(true);
    expect(outcome.attempts).toBe(3);
    expect(delays).toEqual([200, 400]);
  });

  it("should stop at the attempt limit", async () => {
    const {sleep} = recorder();
    const outcome = await withRetry({attempts: 2}, async () => {
      throw new Error("always");
    }, sleep);
    expect(outcome.ok).toBe(false);
    /** attempts is the number of retries, so two attempts means three tries */
    expect(outcome.attempts).toBe(3);
  });

  it("should not retry a permanent failure", async () => {
    /** a decode failure would produce the same error again */
    const {delays, sleep} = recorder();
    let calls = 0;
    const outcome = await withRetry({attempts: 5}, async () => {
      calls++;
      throw new KafkaError("cannot decode", false);
    }, sleep);
    expect(outcome.ok).toBe(false);
    expect(calls).toBe(1);
    expect(delays).toEqual([]);
  });

  it("should cap the backoff at the configured maximum", async () => {
    const {delays, sleep} = recorder();
    await withRetry({attempts: 4, backoff: {initial: 1_000, max: 1_500, factor: 2}}, async () => {
      throw new Error("always");
    }, sleep);
    /** 4 retries means 5 tries, so 4 backoffs, and none above the cap */
    expect(delays).toEqual([1_000, 1_500, 1_500, 1_500]);
    expect(Math.max(...delays)).toBe(1_500);
  });

  it("should use the documented defaults", async () => {
    const {delays, sleep} = recorder();
    await withRetry(undefined, async () => {
      throw new Error("always");
    }, sleep);
    expect(delays).toHaveLength(3);
    expect(delays[0]).toBe(DEFAULT_RETRY.backoff.initial);
  });

  it("should still try once with attempts 0", async () => {
    /** zero retries is not zero attempts */
    const {delays, sleep} = recorder();
    let calls = 0;
    await withRetry({attempts: 0}, async () => {
      calls++;
      throw new Error("always");
    }, sleep);
    expect(calls).toBe(1);
    expect(delays).toEqual([]);
  });
});
