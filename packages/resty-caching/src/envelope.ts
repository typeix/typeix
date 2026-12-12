import {deflateRawSync, inflateRawSync} from "zlib";

/**
 * Format generation of the payload, in the low nibble of the first byte.
 *
 * The flags live in the high nibble, which is not cosmetic: with `FORMAT` and `COMPRESSED` both
 * `1`, `FORMAT | COMPRESSED` is `1` again, so an uncompressed entry read as compressed and every
 * value came back as "invalid block type". Two fields need two bit ranges.
 */
const FORMAT = 1;

/** the payload is deflate-raw compressed, high nibble */
const COMPRESSED = 0b0001;

/** the payload is deflate-raw compressed, high nibble */
const COMPRESSED_SHIFT = 4;

/**
 * @since 9.7.0
 * @function
 * @name encodeValue
 *
 * @description
 * Serialise a method result into the bytes the store keeps.
 *
 * Rules, all of which a cache must have and most wrappers forget:
 *
 * - `undefined` is refused. The DI executor treats an undefined result as "not computed yet" and
 *   runs the method again, so an entry could never be served from it.
 * - A non-JSON value is refused loudly. `JSON.stringify(Buffer)` or a class instance silently
 *   produces something that comes back as a plain object, and a caller then gets a broken value
 *   instead of an error.
 * - Compression is opt-in by size, because most entries are small and deflate costs more than it
 *   saves below a few kilobytes.
 *
 * @param value the method result
 * @param compressOver byte threshold, `0` disables compression
 */
export function encodeValue(value: any, compressOver: number): Buffer {
  if (value === undefined) {
    throw new Error(
      "Cache cannot store undefined: the DI executor treats it as an uncomputed result and " +
      "would run the method again, returning undefined to the caller"
    );
  }
  const json = JSON.stringify(value);
  if (json === undefined) {
    /**
     * `null` is never named here: it stringifies to `"null"`, so whatever reaches this branch is a
     * function, a symbol or another type JSON has no representation for.
     */
    throw new Error(
      `Cache cannot store a ${typeof value} value, ` +
      "only a JSON serialisable result is cacheable"
    );
  }
  const raw = Buffer.from(json, "utf8");
  const useCompression = compressOver > 0 && raw.length > compressOver;
  const header = useCompression ? FORMAT | (COMPRESSED << COMPRESSED_SHIFT) : FORMAT;
  if (!useCompression) {
    return Buffer.concat([Buffer.from([header]), raw]);
  }
  return Buffer.concat([Buffer.from([header]), deflateRawSync(raw)]);
}

/**
 * @since 9.7.0
 * @function
 * @name decodeValue
 *
 * @description
 * Read a payload back, refusing a generation this build does not know.
 *
 * A corrupt entry is not repaired and not rethrown as a miss: it is named, so a format change or a
 * wrong key prefix is visible instead of behaving like an empty cache.
 *
 * @param payload the bytes from the store
 */
export function decodeValue(payload: Buffer): any {
  const format = payload[0] & 0b1111;
  if (format !== FORMAT) {
    throw new Error(
      `Cache entry has payload format ${format}, this version reads ${FORMAT} - ` +
      "it was written by another release, change the namespace to isolate the two"
    );
  }
  const body = payload.subarray(1);
  const compressed = ((payload[0] >> COMPRESSED_SHIFT) & COMPRESSED) === 1;
  const json = compressed ? inflateRawSync(body) : body;
  return JSON.parse(json.toString("utf8"));
}
