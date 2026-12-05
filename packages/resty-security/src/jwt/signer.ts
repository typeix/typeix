import {createHmac, createSign} from "node:crypto";
import {isNumber, isObject} from "@typeix/utils";
import {base64urlEncode} from "./base64url";
import {JwtClaims, JwtHeader} from "./types";

/**
 * @since 9.1.0
 * @interface
 * @name JwtSignOptions
 *
 * @description
 * Signing input
 */
export interface JwtSignOptions {
  /** algorithm, `HS*` or `RS*` */
  algorithm?: string;
  /** HMAC secret for `HS*` */
  secret?: string | Buffer;
  /** RSA private key (PEM) for `RS*` */
  privateKey?: string | Buffer;
  /** extra header fields, e.g. `kid` */
  header?: Partial<JwtHeader>;
  /** seconds from now, sets `exp` when the claim is absent */
  expiresIn?: number;
  /** seconds from now, sets `iat` when the claim is absent */
  issuedAt?: number;
}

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
 * @function
 * @name signJwt
 *
 * @description
 * Create a compact JWS.
 *
 * Included because issuing and verifying have to agree on the exact encoding, and because a test that
 * builds a token by hand would verify the implementation against itself. Only `HS*` and `RS*` are
 * supported, matching the verifier; `none` is never produced.
 *
 * @param claims
 * @param options
 * @returns the compact token
 */
export function signJwt(claims: JwtClaims, options: JwtSignOptions = {}): string {
  const algorithm = options.algorithm ?? "HS256";
  const digest = DIGESTS[algorithm];
  if (digest === undefined) {
    throw new Error(`jwt: cannot sign with "${algorithm}"`);
  }
  if (!isObject(claims)) {
    throw new Error("jwt: claims must be an object");
  }

  const now = Math.floor(Date.now() / 1000);
  const payload: JwtClaims = {...claims};
  if (options.issuedAt !== undefined && !isNumber(payload.iat)) {
    payload.iat = now + options.issuedAt;
  }
  if (options.expiresIn !== undefined && !isNumber(payload.exp)) {
    payload.exp = now + options.expiresIn;
  }

  const header: JwtHeader = {typ: "JWT", ...(options.header ?? {}), alg: algorithm};
  const signingInput = `${base64urlEncode(JSON.stringify(header))}.${base64urlEncode(JSON.stringify(payload))}`;

  if (algorithm.startsWith("HS")) {
    if (options.secret === undefined) {
      throw new Error(`jwt: ${algorithm} requires a secret`);
    }
    const signature = createHmac(digest, options.secret).update(signingInput).digest();
    return `${signingInput}.${base64urlEncode(signature)}`;
  }
  if (options.privateKey === undefined) {
    throw new Error(`jwt: ${algorithm} requires a privateKey`);
  }
  const rsaSignature = createSign(`RSA-${digest.toUpperCase()}`).update(signingInput).sign(options.privateKey);
  return `${signingInput}.${base64urlEncode(rsaSignature)}`;
}
