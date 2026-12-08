import {getClassMetadata} from "@typeix/metadata";
import type {DefaultAuthenticator} from "@typeix/resty-security";
import {GrpcInterceptor} from "../interceptors/chain";
import {GuardOptions, guardsFrom, trySecurity} from "./guard";

/**
 * @since 9.5.0
 * @function
 * @name securityBridge
 *
 * @description
 * Derive a gRPC interceptor from the `@SecurityConfiguration` of a root module.
 *
 * This is what keeps **one rule list** covering both transports. The rules, the credential header
 * and the authenticator are the application's own; the only new thing here is the transport
 * adaptation, which `guardsFrom` already owns — a gRPC call has metadata instead of headers and a
 * status instead of an http code.
 *
 * The authenticator is the **same instance** the HTTP chain uses. `@SecurityConfiguration`
 * registers it under its own token on the module injector at boot, so resolving it here cannot
 * produce a second one built from a different store.
 *
 * Only `guards`, `tokenHeader` and `tokenPrefix` carry over. `cors`, `csrf`, `challengeMessage` and
 * `guestFactory` are HTTP only and are **not** applied: a gRPC call has no origin, no cookie jar,
 * and no redirect to challenge.
 *
 * @param Class the root module carrying `@SecurityConfiguration`
 * @param injector the module injector, which holds the authenticator
 * @param options credential overrides; the declared header and prefix win when these are absent
 * @returns the interceptor, or `undefined` when no rules are declared
 * @throws Error when rules are declared but the authenticator cannot be resolved
 *
 * @example
 * // `pipeGrpc` does this itself; call it directly to build the interceptor by hand
 * const interceptor = securityBridge(Application, injector);
 */
export function securityBridge(
  Class: Function,
  injector?: any,
  options: GuardOptions = {}
): GrpcInterceptor | undefined {
  const security = trySecurity();
  if (security === undefined) {
    /**
     * Without the package there is no `@SecurityConfiguration` to read either, because the
     * decorator could not have run. An absent module therefore means an application that declared
     * no rules, not a misconfiguration — which is why this returns rather than throws.
     */
    return undefined;
  }
  const config = declaredConfig(security, Class);
  if (config === undefined) {
    return undefined;
  }
  return guardsFrom(security.buildGuards(config.guards), {
    tokenHeader: options.tokenHeader ?? config.tokenHeader,
    tokenPrefix: options.tokenPrefix ?? config.tokenPrefix,
    authenticator: options.authenticator ?? authenticatorOf(injector, security, config)
  });
}

/**
 * The `SecurityConfig` a root module declared, if any.
 *
 * @param security the `@typeix/resty-security` module
 * @param Class the root module
 */
function declaredConfig(security: any, Class: Function): any | undefined {
  try {
    return getClassMetadata(security.SecurityConfiguration, Class)?.args;
  } catch {
    /**
     * `getClassMetadata` throws when the class carries no class decorator metadata, and when the
     * decorator was never invoked it has no id to look up. Both mean "no rules declared here".
     */
    return undefined;
  }
}

/**
 * The authenticator the HTTP chain resolved, read off the module injector.
 *
 * @param injector the module injector
 * @param security the `@typeix/resty-security` module
 * @param config the declared configuration
 * @returns the instance, or `undefined` for a guest-only configuration
 * @throws Error naming both ways out when rules are declared and nothing is registered
 */
function authenticatorOf(injector: any, security: any, config: any): DefaultAuthenticator | undefined {
  if (config.authenticator === undefined) {
    /** a guest-only configuration: every caller is a guest, which is what the rules are written for */
    return undefined;
  }
  if (injector !== undefined) {
    try {
      const resolved = injector.get(security.DefaultAuthenticator);
      if (resolved !== undefined) {
        return resolved;
      }
    } catch {
      /** nothing registered under the token; the error below says what to do about it */
    }
  }
  throw new Error(
    "@typeix/resty-grpc: the security bridge could not resolve the authenticator declared by " +
    "@SecurityConfiguration - register DefaultAuthenticator in @RootModule({shared_providers}), " +
    "or pass it with security: {authenticator}"
  );
}
