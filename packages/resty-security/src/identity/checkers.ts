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
  constructor(
    private readonly store: IdentityStore,
    private readonly hasher: PasswordHasher,
    /** value used as the hash target for an unknown name */
    private readonly dummyHash?: string
  ) {
  }

  supports(kind: string): boolean {
    return kind === "login";
  }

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
  constructor(
    private readonly verify: (token: string) => Promise<Identity | null> | Identity | null
  ) {
  }

  supports(kind: string): boolean {
    return kind === "token";
  }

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
