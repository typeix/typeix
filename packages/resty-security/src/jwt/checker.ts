import {Identity} from "../identity/model";
import {CredentialChecker} from "../identity/store";
import {JwtVerifier} from "./verifier";

/**
 * @since 9.1.0
 * @class
 * @name JwtTokenChecker
 * @constructor
 *
 * @description
 * Plugs a `JwtVerifier` into a `DefaultAuthenticator`.
 *
 * A rejected token answers `null`, which the authenticator treats as "not matched" rather than as
 * an error, so a bad token ends up as a 401 from the guard chain and no exception reaches the router.
 *
 * @example
 * const authenticator = new DefaultAuthenticator()
 *   .add(new JwtTokenChecker(new JwtVerifier({algorithms: ["HS256"], secret: process.env.JWT_SECRET})));
 */
export class JwtTokenChecker implements CredentialChecker {
  /**
   * @param verifier the verifier whose policy decides what the token must satisfy
   */
  constructor(private readonly verifier: JwtVerifier) {
  }

  /**
   * Whether this checker answers a bearer token
   * @param kind credential kind
   */
  supports(kind: string): boolean {
    return kind === "token";
  }

  /**
   * Verify the token and map its claims to an identity
   *
   * Every failure - signature, expiry, audience - answers `null`, so a rejected token becomes a
   * `401` from the chain instead of an exception.
   *
   * @param value the compact token
   * @returns the identity, or null when the token was rejected
   */
  async check(value: string): Promise<Identity | null> {
    return await this.verifier.resolve(value);
  }
}
