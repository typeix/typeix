import {Identity} from "../identity/model";

/**
 * @since 9.1.0
 * @interface
 * @name JwtHeader
 *
 * @description
 * The decoded JOSE header, only the fields this package reads
 */
export interface JwtHeader {
  [key: string]: any;

  /** signature algorithm; verified against the policy allowlist, never used to pick a path */
  alg?: string;
  /** token type, conventionally `JWT` */
  typ?: string;
  /** key id, for a policy that rotates keys */
  kid?: string;
}

/**
 * @since 9.1.0
 * @interface
 * @name JwtClaims
 *
 * @description
 * Registered claims this package validates, plus anything else the issuer puts in
 */
export interface JwtClaims {
  [key: string]: any;

  /** subject, mapped to `Identity.name` by default */
  sub?: string;
  /** expiration, seconds since epoch */
  exp?: number;
  /** not before, seconds since epoch */
  nbf?: number;
  /** issued at, seconds since epoch */
  iat?: number;
  /** issuer */
  iss?: string;
  /** audience, a string or a list */
  aud?: string | Array<string>;
  /** token id */
  jti?: string;
}

/**
 * @since 9.1.0
 * @interface
 * @name JwtVerifierOptions
 *
 * @description
 * Verification policy. Every field is opt in: what is not configured is not enforced.
 */
export interface JwtVerifierOptions {
  /**
   * Algorithms accepted, e.g. `["HS256"]` or `["RS256","RS384"]`.
   *
   * Required, and the header `alg` must be one of them. This is the guard against algorithm
   * confusion: without an allowlist a token signed `HS256` with the public key as the secret would
   * verify against an `RS256` configuration.
   */
  algorithms: Array<string>;
  /** HMAC secret for `HS*` */
  secret?: string | Buffer;
  /** RSA/EC public key (PEM) for `RS*` */
  publicKey?: string | Buffer;
  /** expected issuer, checked when set */
  issuer?: string;
  /** expected audience, checked when set, matches any of the list */
  audience?: string | Array<string>;
  /** allowed clock skew in seconds for `exp` and `nbf`, defaults to 0 */
  clockTolerance?: number;
  /** current time in seconds, injectable for tests */
  now?: () => number;
  /**
   * Minimum remaining lifetime in seconds. A token about to expire can be rejected here instead of
   * failing at the next request.
   */
  minValidity?: number;
  /** claim holding the grants, defaults to `grants` */
  grantsClaim?: string;
  /** claim holding the attributes, defaults to `attributes` */
  attributesClaim?: string;
  /** prefix added to a grant that does not already carry it, defaults to none */
  rolePrefix?: string;
  /** build the identity yourself, it wins over the claim mapping */
  mapClaims?: (claims: JwtClaims, header: JwtHeader) => Identity | Promise<Identity>;
}

/**
 * @since 9.1.0
 * @interface
 * @name VerifiedJwt
 *
 * @description
 * A token that passed signature and claim validation
 */
export interface VerifiedJwt {
  /** decoded header */
  header: JwtHeader;
  /** decoded payload */
  claims: JwtClaims;
  /** base64url signature part, as it appeared */
  signature: string;
  /** `header.payload`, the bytes the signature covers */
  signingInput: string;
}
