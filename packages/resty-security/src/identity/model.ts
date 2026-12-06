/**
 * @since 9.1.0
 * @interface
 * @name Grant
 *
 * @description
 * One thing an identity is allowed to do.
 *
 * A grant is either a role, matched through `inGrant("EDITOR")`, or a permission, matched
 * through `may("article:write")`. The two are kept in one list so a rule can mix them, and the
 * prefix that turns a role name into a grant is configurable.
 */
export interface Grant {
  /** grant identifier, e.g. `ROLE_EDITOR` or `article:write` */
  name: string;
}

/**
 * @since 9.1.0
 * @interface
 * @name Identity
 *
 * @description
 * An authenticated (or guest) caller.
 *
 * Kept as a plain object instead of a class so it can be serialised into a token and read
 * without instantiating anything.
 */
export interface Identity {
  /** stable identifier, the name the rules compare against */
  name: string;
  /** grants held by the identity, already including the role prefix */
  grants: Array<string>;
  /** extra attributes, available to rule expressions as `identity.attributes.x` */
  attributes?: Record<string, any>;
  /** false for the implicit guest identity */
  authenticated: boolean;
  /** when the identity was established, ms since epoch */
  issuedAt?: number;
  /** when the identity expires, ms since epoch */
  expiresAt?: number;
}

/**
 * @since 9.1.0
 * @interface
 * @name Credential
 *
 * @description
 * Proof presented by a caller, before it is resolved into an identity
 */
export interface Credential {
  /** how the credential was presented */
  kind: "login" | "token" | "guest";
  /** the raw value, e.g. a bearer token or `user:password` */
  value: string;
  /** header the value came from, when it came from a header */
  header?: string;
}

/**
 * The implicit identity of an unauthenticated caller.
 *
 * It exists so that `allow()` and `identified()` can both be expressed without null checks, and
 * so a rule can inspect `identity.authenticated` instead of a missing value.
 *
 * @since 9.1.0
 */
export const GUEST_IDENTITY: Identity = Object.freeze({
  name: "guest",
  grants: [],
  authenticated: false,
  attributes: {}
});

/**
 * @since 9.1.0
 * Build a guest identity, optionally carrying attributes resolved from the request
 * @param attributes
 */
export function guestIdentity(attributes?: Record<string, any>): Identity {
  return {...GUEST_IDENTITY, attributes: attributes ?? {}};
}

/**
 * @since 9.1.0
 * Build an identity from a partial description
 * @param identity
 */
export function identityOf(identity: Partial<Identity> & {name: string}): Identity {
  return {
    name: identity.name,
    grants: identity.grants ?? [],
    attributes: identity.attributes ?? {},
    authenticated: identity.authenticated !== false,
    issuedAt: identity.issuedAt,
    expiresAt: identity.expiresAt
  };
}

/**
 * @since 9.1.0
 * Is the identity still valid at a point in time
 * @param identity
 * @param now
 */
export function isIdentityValid(identity: Identity, now: number = Date.now()): boolean {
  if (identity.authenticated !== true) {
    return false;
  }
  if (identity.expiresAt === undefined) {
    return true;
  }
  return identity.expiresAt > now;
}

/**
 * @since 9.1.0
 * Convert a role name into the grant it is stored as
 * @param role
 * @param rolePrefix
 */
export function grantForRole(role: string, rolePrefix = "ROLE_"): string {
  return `${rolePrefix}${role}`;
}

/**
 * @since 9.1.0
 * Does the identity hold a grant
 * @param identity
 * @param grant
 */
export function holdsGrant(identity: Identity, grant: string): boolean {
  return identity.grants.indexOf(grant) !== -1;
}
