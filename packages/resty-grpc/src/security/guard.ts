import {Metadata} from "@grpc/grpc-js";
import {status} from "@grpc/grpc-js";
import type {DefaultAuthenticator, ExpressionScope, GuardBuilder, Identity} from "@typeix/resty-security";
import {CallContext, GrpcInterceptor} from "../interceptors/chain";
import {GrpcError} from "../helpers/status";

/**
 * `@typeix/resty-security`, when it is installed.
 *
 * The package declares it as an **optional** peer dependency, so a top level import would make
 * `require("@typeix/resty-grpc")` fail with MODULE_NOT_FOUND for an application that never writes a
 * rule. Resolving it here keeps the entry point loadable without it, which is the same treatment
 * `@grpc/reflection` gets in `server.ts`. `require` caches, so a lookup per call is a map hit.
 *
 * @returns the module, or `undefined` when it is not installed
 */
export function trySecurity(): any | undefined {
  try {
    return require("@typeix/resty-security");
  } catch {
    return undefined;
  }
}

/**
 * The same module, with a sentence instead of a require stack when it is missing.
 *
 * @returns the module
 * @throws Error naming the package
 */
function requireSecurity(): any {
  const security = trySecurity();
  if (security === undefined) {
    throw new Error(
      "@typeix/resty-grpc: the security guard needs @typeix/resty-security, install it or set security: false"
    );
  }
  return security;
}

/**
 * @since 9.5.0
 * @interface
 * @name GuardOptions
 *
 * @description
 * What a gRPC guard needs from the application.
 *
 * @typeix/resty-security owns the rule grammar, the identity model and the authenticator. What it
 * cannot own is the transport: a gRPC call has metadata instead of headers, and a status instead of
 * an http code. That adaptation is all this file does.
 */
export interface GuardOptions {
  /**
   * Where the credential is read from.
   *
   * `"authorization"` follows the HTTP convention, `Bearer <token>`, because that is what a client
   * library usually already sends.
   */
  tokenHeader?: string;
  /** prefix stripped from the header value, defaults to `Bearer ` */
  tokenPrefix?: string;
  /**
   * Resolves the caller.
   *
   * When omitted, the `DefaultAuthenticator` from the application injector is used, so a service
   * that already configured `@SecurityConfiguration` needs nothing else here.
   */
  authenticator?: DefaultAuthenticator | (() => DefaultAuthenticator);
}

/**
 * @since 9.5.0
 * @function
 * @name guardScope
 *
 * @description
 * The `ExpressionScope` a gRPC rule sees.
 *
 * A rule written for HTTP transfers without changes: `path` is the rpc path
 * (`/vault.VaultService/Stats`), `method` is `"POST"` because every rpc is a POST on the wire, and
 * `header('x-tenant')` reads the metadata entry. That mapping is the whole point — one rule
 * vocabulary for both transports.
 *
 * @param context the call
 * @param identity the resolved caller
 */
export function guardScope(context: CallContext, identity: Identity): ExpressionScope {
  return {
    path: context.path,
    method: "POST",
    headers: metadataAsHeaders(context.metadata),
    identity
  } as ExpressionScope;
}

/**
 * Metadata as the header record a rule expects.
 *
 * Values are decoded as UTF-8 because gRPC sends text metadata as a `Buffer`, and a rule comparing
 * `header('x-tenant') == 'acme'` should not care.
 *
 * @param metadata the call metadata
 */
function metadataAsHeaders(metadata: Metadata | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  const entries = typeof (metadata as any)?.getMap === "function" ?
    Object.entries((metadata as any).getMap()) :
    Object.entries((metadata as any) ?? {});
  for (const [key, value] of entries) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first === undefined) {
      continue;
    }
    headers[key.toLowerCase()] = Buffer.isBuffer(first) ? first.toString("utf8") : String(first);
  }
  return headers;
}

/**
 * @since 9.5.0
 * @function
 * @name credentialOf
 *
 * @description
 * The credential a call presents, in the shape `DefaultAuthenticator` expects.
 *
 * @param context the call
 * @param options token header and prefix
 */
export function credentialOf(
  context: CallContext,
  options: GuardOptions = {}
): {kind: string; value: string} {
  const header = options.tokenHeader ?? "authorization";
  const prefix = options.tokenPrefix ?? "Bearer ";
  const raw = context.metadata?.get?.(header)?.[0];
  const value = raw === undefined ? "" : Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw);
  if (value.startsWith(prefix)) {
    return {kind: "token", value: value.slice(prefix.length)};
  }
  return {kind: value === "" ? "guest" : "token", value};
}

/**
 * @since 9.5.0
 * @function
 * @name guard
 *
 * @description
 * Build an interceptor from a rule expression.
 *
 * The rule is parsed **once**, when the module is loaded, so a bad rule fails at boot with the same
 * `unknown rule function …` an HTTP rule produces. Denials map to gRPC status codes rather than http
 * ones:
 *
 * | Caller | Status |
 * |---|---|
 * | anonymous, denied | `UNAUTHENTICATED` (16) |
 * | identified, denied | `PERMISSION_DENIED` (7) |
 *
 * That is the 401/403 split the HTTP chain makes, expressed in gRPC terms.
 *
 * @param expression the rule, e.g. `may('vault:write')`
 * @param options credential source
 * @returns an interceptor for `@GrpcController({interceptors})` or `pipeGrpc({interceptors})`
 *
 * @example
 * \@GrpcController({service: "vault.VaultService", interceptors: [guard("inGrant('ADMIN')")]})
 * class VaultController {}
 */
export function guard(expression: string, options: GuardOptions = {}): GrpcInterceptor {
  /**
   * Parsed here, so a typo fails when the module loads rather than on the first call. Reaching this
   * line is also what makes the optional dependency mandatory: a caller of `guard()` wants a rule,
   * and a rule needs the package that parses it.
   */
  const {parseExpression, evaluateExpression} = requireSecurity();
  const parsed = parseExpression(expression);
  return async (context, next) => {
    const identity = await resolveIdentity(context, options);
    const decision = evaluateExpression(parsed, guardScope(context, identity));
    if (!decision) {
      throw new GrpcError(
        identity.authenticated ? status.PERMISSION_DENIED : status.UNAUTHENTICATED,
        `Forbidden: ${expression}`
      );
    }
    return next();
  };
}

/**
 * Resolve the caller for one call.
 * @param context the call
 * @param options credential source
 */
async function resolveIdentity(context: CallContext, options: GuardOptions): Promise<Identity> {
  /** only reachable from `guard` or `guardsFrom`, both of which already required the module */
  const {guestIdentity} = requireSecurity();
  const source = typeof options.authenticator === "function" ? options.authenticator() : options.authenticator;
  if (source === undefined) {
    /**
     * Without an authenticator the caller is a guest, which is the same choice the HTTP chain makes:
     * a rule that only needs `open()` keeps working, and `identified()` answers false.
     */
    return guestIdentity();
  }
  const credential = credentialOf(context, options);
  const resolved = await source.authenticate(credential);
  return resolved ?? guestIdentity();
}

/**
 * @since 9.5.0
 * @function
 * @name guardsFrom
 *
 * @description
 * Adapt an existing `GuardBuilder`, for an application that already declares its rules once.
 *
 * @param builder the builder, e.g. from `buildGuards(...)`
 * @param options credential source
 */
export function guardsFrom(builder: GuardBuilder, options: GuardOptions = {}): GrpcInterceptor {
  return async (context, next) => {
    const identity = await resolveIdentity(context, options);
    const decision = builder.allows({
      path: context.path,
      method: "POST",
      headers: metadataAsHeaders(context.metadata)
    } as any, identity);
    if (!decision.allowed) {
      throw new GrpcError(
        identity.authenticated ? status.PERMISSION_DENIED : status.UNAUTHENTICATED,
        "Forbidden"
      );
    }
    return next();
  };
}

/**
 * @since 9.5.0
 * @function
 * @name buildGuard
 *
 * @description
 * Build an interceptor from a rule list, mirroring `@SecurityConfiguration`'s shape.
 *
 * @param configure the rule list
 * @param options credential source
 */
export function buildGuard(
  configure: (guards: GuardBuilder) => void,
  options: GuardOptions = {}
): GrpcInterceptor {
  return guardsFrom(requireSecurity().buildGuards(configure), options);
}
