import {buildKey, encodeArguments, encodeIdentity, resolveNamespace, ttlOf} from "./keys";

describe("keys", () => {

  const context = {
    namespace: "app",
    policy: "user",
    version: 0,
    method: "",
    separator: ":",
    maxLength: 512
  };

  describe("buildKey", () => {

    it("should keep the policy in a cluster hash tag", () => {
      expect(buildKey(context, "42")).toBe("app:cache:{user}:user:v0:42");
    });

    it("should place a prefix before the generation", () => {
      expect(buildKey({...context, prefix: "find"}, "42")).toBe("app:cache:{user}:user:find:v0:42");
    });

    it("should omit an empty prefix", () => {
      expect(buildKey({...context, prefix: ""}, "42")).toBe("app:cache:{user}:user:v0:42");
    });

    it("should carry the generation", () => {
      expect(buildKey({...context, version: 7}, "42")).toBe("app:cache:{user}:user:v7:42");
    });

    it("should refuse a key above the limit", () => {
      expect(() => buildKey({...context, maxLength: 10}, "42")).toThrow(/limit is 10/);
    });

    it("should accept a key of exactly the limit", () => {
      const key = buildKey(context, "42");

      expect(buildKey({...context, maxLength: key.length}, "42")).toBe(key);
    });
  });

  describe("encodeArguments", () => {

    it("should keep a string and a number apart", () => {
      expect(encodeArguments([1])).not.toBe(encodeArguments(["1"]));
    });

    it("should encode an absent argument as null", () => {
      expect(encodeArguments([undefined])).toBe("null");
    });

    it("should encode several arguments in order", () => {
      /**
       * Each argument is JSON encoded on its own, which is what keeps `1` and `"1"` apart - a plain
       * join would give both the same suffix.
       */
      expect(encodeArguments(["a", 1])).toBe("\"a\"|1");
      expect(encodeArguments([1, "a"])).toBe("1|\"a\"");
    });

    it("should encode an object argument", () => {
      expect(encodeArguments([{id: "42"}])).toBe("{\"id\":\"42\"}");
    });

    it("should encode no arguments as an empty suffix", () => {
      expect(encodeArguments([])).toBe("");
    });

    it("should keep two arguments of one call apart from one argument", () => {
      expect(encodeArguments(["a", "b"])).not.toBe(encodeArguments(["a"]));
    });
  });

  describe("encodeIdentity", () => {

    it("should pass a string through", () => {
      expect(encodeIdentity("42")).toBe("42");
    });

    it("should turn a number into its text", () => {
      expect(encodeIdentity(42)).toBe("42");
    });

    it("should keep an empty string out of a trailing separator", () => {
      /**
       * An empty suffix would end the key on a separator and read as a different entry from the one
       * written, so it is quoted rather than dropped.
       */
      expect(encodeIdentity("")).toBe("''");
    });

    it("should refuse a non finite number as identity", () => {
      expect(() => encodeIdentity(Number.NaN)).toThrow(/finite number/);
      expect(() => encodeIdentity(Number.POSITIVE_INFINITY)).toThrow(/finite number/);
    });

    it("should refuse an object as identity", () => {
      expect(() => encodeIdentity({} as any)).toThrow(/a string or a number is expected/);
    });

    it("should refuse a boolean as identity", () => {
      expect(() => encodeIdentity(true as any)).toThrow(/a string or a number is expected/);
    });
  });

  describe("resolveNamespace", () => {

    it("should default the namespace", () => {
      expect(resolveNamespace(undefined)).toBe("app");
    });

    it("should default an empty namespace", () => {
      expect(resolveNamespace("")).toBe("app");
    });

    it("should call a function namespace", () => {
      expect(resolveNamespace(() => "v42")).toBe("v42");
    });

    it("should refuse a namespace with a separator", () => {
      expect(() => resolveNamespace("app:v2")).toThrow(/cannot contain/);
    });

    it("should refuse a namespace with a brace", () => {
      /**
       * A brace would open a hash tag of its own and move the key into a slot nobody expected, which
       * only shows up on a cluster.
       */
      expect(() => resolveNamespace("app{v2}")).toThrow(/cannot contain/);
    });
  });

  describe("ttlOf", () => {

    it("should default to sixty seconds", () => {
      expect(ttlOf({}, undefined, undefined)).toBe(60000);
    });

    it("should apply positive jitter", () => {
      expect(ttlOf({ttl: 10}, undefined, 0.5, () => 1)).toBe(15000);
      expect(ttlOf({ttl: 10}, undefined, 0.5, () => 0)).toBe(5000);
    });

    it("should let the override win over the policy", () => {
      expect(ttlOf({ttl: 60}, 5, undefined)).toBe(5000);
    });

    it("should let the decorator jitter win over the policy", () => {
      expect(ttlOf({ttl: 10, jitter: 0}, 5, 0.5, () => 1)).toBe(7500);
    });

    it("should not jitter when the fraction is zero", () => {
      expect(ttlOf({ttl: 10}, undefined, 0, () => 1)).toBe(10000);
    });

    it("should never return less than a millisecond", () => {
      expect(ttlOf({ttl: 0.0001}, undefined, 0)).toBe(1);
    });

    it("should refuse a non positive ttl", () => {
      expect(() => ttlOf({ttl: 0}, undefined, undefined)).toThrow(/positive number/);
      expect(() => ttlOf({ttl: -1}, undefined, undefined)).toThrow(/positive number/);
      expect(() => ttlOf({ttl: Number.NaN}, undefined, undefined)).toThrow(/positive number/);
    });

    it("should refuse a jitter outside the range", () => {
      expect(() => ttlOf({ttl: 10}, undefined, 1)).toThrow(/jitter/);
      expect(() => ttlOf({ttl: 10}, undefined, -0.1)).toThrow(/jitter/);
    });

    it("should accept a jitter of just under one", () => {
      expect(ttlOf({ttl: 10}, undefined, 0.999, () => 1)).toBe(19990);
    });
  });
});