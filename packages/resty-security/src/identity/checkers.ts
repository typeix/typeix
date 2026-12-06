import {Injectable} from "@typeix/di";
import {Identity, identityOf} from "./model";
import {CredentialChecker, IdentityStore} from "./store";
import {PasswordHasher} from "./password-hasher";

/**
 * @since 9.1.0
 * @class
 * @name LoginChecker
 * @constructor
 *
 * @description
 * Checks a `name:password` credential against an `IdentityStore`.
 *
 * A wrong name and a wrong password produce the same result, and an unknown name still runs a
 * hash so the response time does not reveal which account exists.
 */
export class LoginChecker implements CredentialChecker {
  /**
   * @param store where the identity and its password hash are read from
   * @param hasher used to verify the candidate
   * @param dummyHash hash run for an unknown name, so timing does not reveal which accounts exist
   */
  constructor(
    private readonly store: IdentityStore,
    private readonly hasher: PasswordHasher,
    /** value used as the hash target for an unknown name */
    private readonly dummyHash?: string
  ) {
  }

  /**
   * Whether this checker answers a login credential
   * @param kind credential kind
   */
  supports(kind: string): boolean {
    return kind === "login";
  }

  /**
   * Verify a `name:password` pair
   *
   * A malformed pair, an unknown name and a wrong password all answer `null`, so nothing
   * distinguishes "no such account" from "wrong password" in the response.
   *
   * @param value credential value, `name:password`
   * @returns the identity, or null when the credential is not valid
   */
  async check(value: string): Promise<Identity | null> {
    const separator = String(value ?? "").indexOf(":");
    if (separator <= 0) {
      return null;
    }
    const name = value.slice(0, separator);
    const password = value.slice(separator + 1);
    const stored = await this.store.passwordOf(name);
    if (stored === null || stored === undefined) {
      if (this.dummyHash !== undefined) {
        await this.hasher.verify(password, this.dummyHash);
      }
      return null;
    }
    const matched = await this.hasher.verify(password, stored);
    if (!matched) {
      return null;
    }
    const identity = await this.store.find(name);
    return identity === null ? null : identityOf(identity);
  }
}

/**
 * @since 9.1.0
 * @class
 * @name TokenChecker
 * @constructor
 *
 * @description
 * Checks an opaque bearer token against a verifier function.
 *
 * Deliberately not JWT: token shape is the application's business, and a verifier can wrap any
 * library, including one that verifies signatures. This package only needs "token in, identity
 * or null out", which keeps it dependency free.
 */
export class TokenChecker implements CredentialChecker {
  /**
   * @param verify turns a token into an identity, or answers null to reject it
   */
  constructor(
    private readonly verify: (token: string) => Promise<Identity | null> | Identity | null
  ) {
  }

  /**
   * Whether this checker answers a bearer token
   * @param kind credential kind
   */
  supports(kind: string): boolean {
    return kind === "token";
  }

  /**
   * Pass the token to the verifier
   *
   * An empty token is rejected without calling the verifier, because an empty string is what a
   * missing header turns into once it has been split.
   *
   * @param value the token
   * @returns the identity, or null when the verifier rejected it
   */
  async check(value: string): Promise<Identity | null> {
    if (typeof value !== "string" || value.length === 0) {
      return null;
    }
    const identity = await this.verify(value);
    return identity === null || identity === undefined ? null : identityOf(identity);
  }
}

/**
 * @since 9.1.0
 * @class
 * @name DefaultAuthenticator
 * @constructor
 *
 * @description
 * First checker that supports the credential kind and answers wins.
 *
 * Declared injectable so the injector can own the instance: list it in
 * `@RootModule({shared_providers})` and it is built once per application, then handed to the
 * `@SecurityConfiguration` factory, which registers checkers with `add()`. Checkers can still be
 * passed to the constructor when the authenticator is created by hand.
 */
@Injectable()
export class DefaultAuthenticator {
  /**
   * @param checkers checkers to start with; `add()` appends more
   */
  constructor(private readonly checkers: Array<CredentialChecker> = []) {
  }

  /**
   * Register a checker, later ones are appended
   * @param checker
   */
  add(checker: CredentialChecker): this {
    this.checkers.push(checker);
    return this;
  }

  /**
   * Resolve a credential into an identity
   * @param credential
   */
  async authenticate(credential: {kind: string; value: string}): Promise<Identity | null> {
    for (const checker of this.checkers) {
      if (!checker.supports(credential.kind)) {
        continue;
      }
      const identity = await checker.check(credential.value);
      if (identity !== null) {
        return identity;
      }
    }
    return null;
  }
}
