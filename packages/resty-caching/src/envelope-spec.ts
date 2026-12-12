import {decodeValue, encodeValue} from "./envelope";

/**
 * The compressed flag lives in the high nibble and the format in the low one.
 */
const compressedFlag = (payload: Buffer): number => (payload[0] >> 4) & 1;
const format = (payload: Buffer): number => payload[0] & 0b1111;

describe("envelope", () => {

  describe("round trip", () => {

    it("should round trip an object", () => {
      expect(decodeValue(encodeValue({id: "42"}, 0))).toEqual({id: "42"});
    });

    it("should round trip null", () => {
      expect(decodeValue(encodeValue(null, 0))).toBeNull();
    });

    it("should round trip an array", () => {
      expect(decodeValue(encodeValue([1, "a", null], 0))).toEqual([1, "a", null]);
    });

    it("should round trip a nested value", () => {
      const value = {users: [{id: "1", tags: ["a", "b"]}], count: 2, missing: null};

      expect(decodeValue(encodeValue(value, 0))).toEqual(value);
    });

    it("should round trip a value with unicode", () => {
      const value = {name: "Ünïcøde ✓ 日本語"};

      expect(decodeValue(encodeValue(value, 0))).toEqual(value);
    });

    it("should round trip a boolean and a number", () => {
      expect(decodeValue(encodeValue(false, 0))).toBe(false);
      expect(decodeValue(encodeValue(0, 0))).toBe(0);
    });
  });

  describe("refusals", () => {

    it("should refuse undefined", () => {
      /**
       * The DI executor treats an undefined result as "not computed yet" and runs the method again,
       * so an entry could never be served from it.
       */
      expect(() => encodeValue(undefined, 0)).toThrow(/cannot store undefined/);
    });

    it("should refuse a value JSON cannot carry", () => {
      expect(() => encodeValue(() => 1, 0)).toThrow(/only a JSON serialisable result is cacheable/);
    });

    it("should refuse another payload generation", () => {
      const encoded = encodeValue({id: "42"}, 0);
      encoded[0] = 9;

      expect(() => decodeValue(encoded)).toThrow(/payload format 9/);
    });

    it("should refuse a payload that is not JSON", () => {
      expect(() => decodeValue(Buffer.from([1, 0xff, 0xfe, 0x00]))).toThrow();
    });
  });

  describe("header", () => {

    it("should keep the format and the compressed flag in separate nibbles", () => {
      const small = encodeValue({id: "42"}, 0);
      const large = encodeValue({text: "x".repeat(5000)}, 8);

      expect(format(small)).toBe(1);
      expect(compressedFlag(small)).toBe(0);
      expect(format(large)).toBe(1);
      expect(compressedFlag(large)).toBe(1);

      /**
       * Were both fields bit 0, a compressed header would read back as format 1 and every compressed
       * entry would fail as "invalid block type" - the collision the split exists to prevent.
       */
      expect(decodeValue(large)).toEqual({text: "x".repeat(5000)});
    });

    it("should leave one byte for the header", () => {
      const encoded = encodeValue({id: "42"}, 0);

      expect(encoded.length).toBe(Buffer.byteLength(JSON.stringify({id: "42"})) + 1);
    });
  });

  describe("compression", () => {

    it("should compress a repetitive value above the threshold", () => {
      const value = {text: "x".repeat(5000)};
      const encoded = encodeValue(value, 1024);

      expect(compressedFlag(encoded)).toBe(1);
      expect(encoded.length).toBeLessThan(Buffer.byteLength(JSON.stringify(value)));
      expect(decodeValue(encoded)).toEqual(value);
    });

    it("should leave a value at the threshold uncompressed", () => {
      const value = {text: "x".repeat(200)};
      const encoded = encodeValue(value, Buffer.byteLength(JSON.stringify(value)));

      expect(compressedFlag(encoded)).toBe(0);
      expect(decodeValue(encoded)).toEqual(value);
    });

    it("should leave a value below the threshold uncompressed", () => {
      const encoded = encodeValue({id: "42"}, 4096);

      expect(compressedFlag(encoded)).toBe(0);
      expect(decodeValue(encoded)).toEqual({id: "42"});
    });

    it("should disable compression when the threshold is zero", () => {
      const value = {text: "x".repeat(5000)};

      expect(compressedFlag(encodeValue(value, 0))).toBe(0);
    });
  });
});