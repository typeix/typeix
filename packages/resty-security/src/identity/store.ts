import {Identity} from "./model";

/**
 * @since 9.1.0
 * @interface
 * @name IdentityStore
 *
 * @description
 * Where identities come from.
 *
 * The store is the only thing this package needs from the application: it answers "who has this
 * name" and "is this password theirs". Everything else - tokens, sessions, grants - is built on
 * top of it.
 */
export interface IdentityStore {
  /** resolve an identity by name, `null` when unknown */
  find(name: string): Promise<Identity | null>;
  /** the stored password hash of a name, `null` when unknown or passwordless */
  passwordOf(name: string): Promise<string | null>;
}

/**
 * @since 9.1.0
 * @interface
 * @name CredentialChecker
 *
 * @description
 * Turns a credential into an identity, or rejects it.
 *
 * Several checkers can be registered; the first one that answers non-null wins, and a rejection
 * is reported as a denial rather than an exception.
 */
export interface CredentialChecker {
  /** credential kinds this checker handles */
  supports(kind: string): boolean;
  /** resolve the credential, `null` when it is not valid */
  check(value: string): Promise<Identity | null>;
}

/**
 * @since 9.1.0
 * @interface
 * @name Authenticator
 *
 * @description
 * Resolves a credential into an identity using the registered checkers
 */
export interface Authenticator {
  /**
   * Resolve a credential, consulting each checker that supports its kind in order
   * @param credential kind and the raw value from the request
   * @returns the first identity a checker produced, or null
   */
  authenticate(credential: {kind: string; value: string}): Promise<Identity | null>;
}
