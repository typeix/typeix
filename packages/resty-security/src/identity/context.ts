import {Identity, GUEST_IDENTITY} from "../identity/model";

/**
 * Provider token holding the identity of the current request
 * @since 9.1.0
 */
export const IDENTITY_CONTEXT = "@typeix:security:identityContext";

/**
 * Provider token holding the identity itself, for `@CurrentIdentity()`.
 *
 * The context is the mutable holder an authenticator writes into; the identity is the value a
 * handler usually wants, so both are registered.
 * @since 9.1.0
 */
export const IDENTITY = "@typeix:security:identity";

/**
 * @since 9.1.0
 * @class
 * @name IdentityContext
 * @constructor
 *
 * @description
 * Per request (or per websocket connection) holder for the established identity.
 *
 * The context lives on the request injector, never in a module level variable. A singleton would
 * be shared by every concurrent request, which is the classic way to leak one caller's identity
 * into another caller's response.
 */
export class IdentityContext {
  private current: Identity = GUEST_IDENTITY;

  /**
   * Identity established for this request, the guest identity when nothing authenticated
   */
  get identity(): Identity {
    return this.current;
  }

  /**
   * Is the caller authenticated
   */
  get authenticated(): boolean {
    return this.current.authenticated === true;
  }

  /**
   * Replace the identity, used by an authenticator once a credential was accepted
   * @param identity
   */
  setIdentity(identity: Identity): void {
    this.current = identity;
  }

  /**
   * Does the caller hold a grant
   * @param grant
   */
  holds(grant: string): boolean {
    return this.current.grants.indexOf(grant) !== -1;
  }
}
