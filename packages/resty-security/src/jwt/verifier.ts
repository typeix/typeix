import {createHmac, createVerify, timingSafeEqual} from "node:crypto";
import {isArray, isObject} from "@typeix/utils";
import {Identity, identityOf} from "../identity/model";
import {base64urlDecode, base64urlDecodeString} from "./base64url";
import {JwtClaims, JwtHeader, JwtVerifierOptions, VerifiedJwt} from "./types";

/**
 * Digest per accepted algorithm. `none` is intentionally absent: an unsigned token is never
 * accepted, and it must be rejected explicitly rather than by falling through a switch.
 */
const DIGESTS: Record<string, "sha256" | "sha384" | "sha512"> = {
  HS256: "sha256",
  HS384: "sha384",
  HS512: "sha512",
  RS256: "sha256",
  RS384: "sha384",
  RS512: "sha512"
};

/**
 * @since 9.1.0
 * @class
 * @name JwtError
 * @constructor
 *
 * @description
 * A verification failure, with a code the caller can branch on without parsing the message
 */
export class JwtError extends Error {
  /**
   * @param message human readable reason
   * @param code stable code, see the JwtError code table in the README
   */
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "JwtError";
  }
}

function fail(message: string, code: string): never {
  throw new JwtError(message, code);
}

/**
 * Narrowing helpers.
 *
 * `isString`/`isNumber` from `@typeix/utils` are plain predicates, not type guards, so they do not
 * narrow under `strict`. These do, which is what lets this module compile with `strict: true`.
 */
function isText(value: any): value is string {
  return typeof value === "string";
}

function isNumeric(value: any): value is number {
  return typeof value === "number" && !Number.isNaN(value);
}

/**
 * @since 9.1.0
 * @class
 * @name JwtVerifier
 * @constructor
 *
 * @description
 * Verifies a compact JWS (`header.payload.signature`) with `node:crypto`, no dependency.
 *
 * Supports `HS256/384/512` (shared secret) and `RS256/384/512` (public key). Other algorithms are
 * rejected, including `none`: an algorithm the verifier does not implement must never be accepted.
 *
 * The header `alg` is only *checked against the configured allowlist*, never used to choose how to
 * verify beyond that list, which is what stops an attacker from downgrading an RSA configuration to
 * an HMAC signature computed with the public key.
 */
export class JwtVerifier {
  private readonly algorithms: Set<string>;
  private readonly grantsClaim: string;
  private readonly attributesClaim: string;

  /**
   * Validate the policy once, at construction
   *
   * A missing allowlist, a missing key for a configured algorithm or an unsupported algorithm
   * throws `JwtError("…", "config")` here, so a misconfiguration fails at boot and never at the
   * first request.
   *
   * @param options the verification policy
   */
  constructor(private readonly options: JwtVerifierOptions) {
    if (!isArray(options.algorithms) || options.algorithms.length === 0) {
      fail("jwt: algorithms allowlist is required", "config");
    }
    this.algorithms = new Set(options.algorithms);
    for (const algorithm of this.algorithms) {
      if (algorithm === "none" || DIGESTS[algorithm] === undefined) {
        fail(`jwt: unsupported algorithm "${algorithm}"`, "config");
      }
      if (algorithm.startsWith("HS") && options.secret === undefined) {
        fail(`jwt: ${algorithm} requires a secret`, "config");
      }
      if (algorithm.startsWith("RS") && options.publicKey === undefined) {
        fail(`jwt: ${algorithm} requires a publicKey`, "config");
      }
    }
    this.grantsClaim = options.grantsClaim ?? "grants";
    this.attributesClaim = options.attributesClaim ?? "attributes";
  }

  /**
   * Verify a token, throwing a `JwtError` on any failure
   * @param token
   */
  verify(token: string): VerifiedJwt {
    if (!isText(token) || token.length === 0) {
      fail("jwt: token is empty", "malformed");
    }
    const parts = token.split(".");
    if (parts.length !== 3) {
      fail("jwt: expected three dot separated parts", "malformed");
    }
    const [encodedHeader, encodedPayload, signature] = parts;
    if (encodedHeader.length === 0 || encodedPayload.length === 0 || signature.length === 0) {
      fail("jwt: a part is empty", "malformed");
    }

    const header = this.decodeJson(encodedHeader, "header") as JwtHeader;
    if (!isText(header.alg)) {
      fail("jwt: header has no alg", "malformed");
    }
    /**
     * Checked before anything else: an algorithm outside the allowlist is a configuration mismatch
     * or an attack, and in both cases the token must not be touched further.
     */
    if (!this.algorithms.has(header.alg)) {
      fail(`jwt: algorithm "${header.alg}" is not accepted`, "algorithm");
    }

    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const valid = this.verifySignature(header.alg, signingInput, signature);
    if (!valid) {
      fail("jwt: signature does not match", "signature");
    }

    const claims = this.decodeJson(encodedPayload, "payload") as JwtClaims;
    this.verifyClaims(claims);
    return {header, claims, signature, signingInput};
  }

  /**
   * Verify a token and map it to an identity
   * @param token
   */
  async resolve(token: string): Promise<Identity | null> {
    try {
      const verified = this.verify(token);
      /**
       * Mapping is inside the guard on purpose: a correctly signed token with no `sub`, or failing
       * `mapClaims`, is still a non-match. Letting that throw would turn a bad token into a 500
       * instead of a 401.
       */
      return await this.toIdentity(verified.claims, verified.header);
    } catch {
      return null;
    }
  }

  /**
   * Map claims to an identity
   * @param claims
   * @param header
   */
  async toIdentity(claims: JwtClaims, header: JwtHeader = {}): Promise<Identity> {
    if (this.options.mapClaims !== undefined) {
      return await this.options.mapClaims(claims, header);
    }
    const name = isText(claims.sub) ? claims.sub : "";
    if (name.length === 0) {
      fail("jwt: subject is missing", "claims");
    }
    const prefix = this.options.rolePrefix;
    const rawGrants = claims[this.grantsClaim];
    const grants: Array<string> = Array.isArray(rawGrants) ? rawGrants.filter(isText) : [];
    const rawAttributes = claims[this.attributesClaim];
    const attributes = isObject(rawAttributes) && !Array.isArray(rawAttributes) ? rawAttributes : {};
    return identityOf({
      name,
      grants: prefix === undefined ?
        grants :
        grants.map(grant => grant.startsWith(prefix) ? grant : `${prefix}${grant}`),
      attributes,
      /** `iat` and `exp` are seconds, the model uses milliseconds */
      issuedAt: isNumeric(claims.iat) ? claims.iat * 1000 : undefined,
      expiresAt: isNumeric(claims.exp) ? claims.exp * 1000 : undefined
    });
  }

  /**
   * Decode a base64url JSON part
   * @param value
   * @param part
   * @private
   */
  private decodeJson(value: string, part: string): any {
    let text: string;
    try {
      text = base64urlDecodeString(value);
    } catch {
      fail(`jwt: ${part} is not valid base64url`, "malformed");
    }
    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch {
      fail(`jwt: ${part} is not valid JSON`, "malformed");
    }
    if (!isObject(parsed) || isArray(parsed)) {
      fail(`jwt: ${part} is not a JSON object`, "malformed");
    }
    return parsed;
  }

  /**
   * Check the signature for the algorithm that was already validated
   * @param algorithm
   * @param signingInput
   * @param signature
   * @private
   */
  private verifySignature(algorithm: string, signingInput: string, signature: string): boolean {
    const digest = DIGESTS[algorithm];
    let provided: Buffer;
    try {
      provided = base64urlDecode(signature);
    } catch {
      return false;
    }
    if (algorithm.startsWith("HS")) {
      const expected = createHmac(digest, this.options.secret as string | Buffer)
        .update(signingInput)
        .digest();
      /** timing safe, and equal length is required by `timingSafeEqual` */
      if (expected.length !== provided.length) {
        return false;
      }
      return timingSafeEqual(expected, provided);
    }
    try {
      return createVerify(`RSA-${digest.toUpperCase()}`)
        .update(signingInput)
        .verify(this.options.publicKey as string | Buffer, provided);
    } catch {
      return false;
    }
  }

  /**
   * Validate the registered claims
   * @param claims
   * @private
   */
  private verifyClaims(claims: JwtClaims): void {
    const now = this.options.now ? this.options.now() : Math.floor(Date.now() / 1000);
    const tolerance = this.options.clockTolerance ?? 0;

    if (claims.exp !== undefined) {
      if (!isNumeric(claims.exp)) {
        fail("jwt: exp must be a number", "claims");
      }
      if (now - tolerance >= claims.exp) {
        fail("jwt: token is expired", "expired");
      }
      const minValidity = this.options.minValidity ?? 0;
      if (minValidity > 0 && claims.exp - now < minValidity) {
        fail(`jwt: token expires in less than ${minValidity}s`, "expiring");
      }
    }
    if (claims.nbf !== undefined) {
      if (!isNumeric(claims.nbf)) {
        fail("jwt: nbf must be a number", "claims");
      }
      if (now + tolerance < claims.nbf) {
        fail("jwt: token is not valid yet", "not-before");
      }
    }
    if (this.options.issuer !== undefined) {
      if (claims.iss !== this.options.issuer) {
        fail(`jwt: issuer mismatch, expected "${this.options.issuer}"`, "issuer");
      }
    }
    if (this.options.audience !== undefined) {
      /** `Array.isArray` narrows, `isArray` from utils does not */
      const configured: string | Array<string> = this.options.audience;
      const expected: Array<string> = Array.isArray(configured) ? configured : [configured];
      const actual: Array<string> = Array.isArray(claims.aud) ?
        claims.aud.filter(isText) :
        (isText(claims.aud) ? [claims.aud] : []);
      const matched = actual.some(value => expected.indexOf(value) !== -1);
      if (!matched) {
        fail("jwt: audience mismatch", "audience");
      }
    }
  }
}
