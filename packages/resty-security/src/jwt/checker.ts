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
  constructor(private readonly verifier: JwtVerifier) {
  }

  supports(kind: string): boolean {
    return kind === "token";
  }

  async check(value: string): Promise<Identity | null> {
    return await this.verifier.resolve(value);
  }
}
