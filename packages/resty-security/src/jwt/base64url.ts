/**
 * base64url helpers, RFC 7515 §2.
 *
 * JWTs use base64url without padding; `Buffer.from(value, "base64url")` exists in Node, but the
 * encoding side has to be explicit so the output is unpadded and URL safe.
 */

/**
 * @since 9.1.0
 * Encode a buffer or string as unpadded base64url
 * @param value
 */
export function base64urlEncode(value: Buffer | string): string {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");
  return buffer.toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * @since 9.1.0
 * Decode base64url into a buffer, tolerant of padding and of the standard alphabet
 * @param value
 */
export function base64urlDecode(value: string): Buffer {
  if (typeof value !== "string" || /[^A-Za-z0-9\-_=]/.test(value)) {
    throw new Error("invalid base64url value");
  }
  return Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

/**
 * @since 9.1.0
 * Decode base64url into a utf8 string
 * @param value
 */
export function base64urlDecodeString(value: string): string {
  return base64urlDecode(value).toString("utf8");
}
