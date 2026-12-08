import type {DefaultAuthenticator, ExpressionScope, GuardBuilder, Identity} from "@typeix/resty-security";
import {KafkaError} from "../transport/types";
import {KafkaInterceptor, KafkaInterceptorContext} from "../server/interceptors";

/**
 * `@typeix/resty-security`, when it is installed.
 *
 * Resolved lazily so an application that never writes a rule does not parse the expression engine at
 * load. `require` caches, so a lookup per record is a map hit.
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
 * @throws Error naming the package
 */
function requireSecurity(): any {
  const security = trySecurity();
  if (security === undefined) {
    throw new Error(
      "@typeix/resty-kafka: the topic guard needs @typeix/resty-security, install it"
    );
  }
  return security;
}

/**
 * @since 9.6.0
 * @interface
 * @name GuardOptions
 *
 * @description
 * Where the credential of a record is read from.
 *
 * Kafka has no request, so the credential travels in a record header. `"authorization"` with a
 * `Bearer ` prefix is the default because that is what an upstream http service already produces when
 * it publishes on behalf of a caller.
 */
export interface GuardOptions {
  /** header the credential is read from, defaults to `authorization` */
  tokenHeader?: string;
  /** prefix stripped from the header value, defaults to `Bearer ` */
  tokenPrefix?: string;
  /**
   * Resolves the caller.
   *
   * When omitted the record is a guest, which keeps a rule that only uses `open()` working. Pass the
   * application's authenticator — or a factory for it — to identify callers.
   */
  authenticator?: DefaultAuthenticator | (() => DefaultAuthenticator);
}

/**
 * @since 9.6.0
 * @function
 * @name guardScope
 *
 * @description
 * The `ExpressionScope` a topic rule sees.
 *
 * `path` is the topic as a path, so `.match("/orders.*", …)` works the same way it does for a route;
 * `method` is `"CONSUME"`, because a consumer does not make a request and pretending it is a `GET`
 * would make a rule mean something it does not. `header(…)` reads the record headers.
 *
 * @param context the record
 * @param identity the resolved caller
 */
export function guardScope(context: KafkaInterceptorContext, identity: Identity): ExpressionScope {
  return {
    path: context.path,
    method: "CONSUME",
    headers: context.headers,
    identity
  } as ExpressionScope;
}

/**
 * @since 9.6.0
 * @function
 * @name credentialOf
 *
 * @description
 * The credential a record presents, in the shape `DefaultAuthenticator` expects.
 *
 * @param context the record
 * @param options token header and prefix
 */
export function credentialOf(
  context: KafkaInterceptorContext,
  options: GuardOptions = {}
): {kind: string; value: string} {
  const header = options.tokenHeader ?? "authorization";
  const prefix = options.tokenPrefix ?? "Bearer ";
  const value = context.headers[header.toLowerCase()] ?? "";
  if (value.startsWith(prefix)) {
    return {kind: "token", value: value.slice(prefix.length)};
  }
  return {kind: value === "" ? "guest" : "token", value};
}

/**
 * @since 9.6.0
 * @function
 * @name guard
 *
 * @description
 * Refuse records that a rule does not allow.
 *
 * The rule is parsed **once**, when the module loads, so a typo fails at boot rather than on the first
 * record. A denial is a `KafkaError` with `retryable: false`: the same record with the same headers
 * gets the same answer, so retrying it only delays the dead letter.
 *
 * @param expression the rule, e.g. `may('orders:read')`
 * @param options credential source
 * @returns an interceptor for `@KafkaController({interceptors})`
 *
 * @example
 * \@KafkaController({groupId: "workers", interceptors: [guard("may('orders:read')")]})
 * class OrdersController {}
 */
export function guard(expression: string, options: GuardOptions = {}): KafkaInterceptor {
  const {parseExpression, evaluateExpression} = requireSecurity();
  const parsed = parseExpression(expression);
  return {
    intercept: async (context, next) => {
      const identity = await resolveIdentity(context, options);
      if (!evaluateExpression(parsed, guardScope(context, identity))) {
        throw new KafkaError(`Forbidden: ${expression}`, false);
      }
      await next();
    }
  };
}

/**
 * @since 9.6.0
 * @function
 * @name guardsFrom
 *
 * @description
 * Adapt an existing `GuardBuilder`, for an application that already declares its rules once.
 *
 * @param builder the builder, e.g. from `buildGuards(...)`
 * @param options credential source
 */
export function guardsFrom(builder: GuardBuilder, options: GuardOptions = {}): KafkaInterceptor {
  return {
    intercept: async (context, next) => {
      const identity = await resolveIdentity(context, options);
      const decision = builder.allows(guardScope(context, identity) as any, identity);
      if (!decision.allowed) {
        throw new KafkaError("Forbidden", false);
      }
      await next();
    }
  };
}

/**
 * @since 9.6.0
 * @function
 * @name buildGuard
 *
 * @description
 * Build an interceptor from a rule list, the shape `@SecurityConfiguration` already uses.
 *
 * @param configure the rule list
 * @param options credential source
 */
export function buildGuard(configure: (guards: GuardBuilder) => void, options: GuardOptions = {}): KafkaInterceptor {
  return guardsFrom(requireSecurity().buildGuards(configure), options);
}

/**
 * Resolve the caller of one record.
 * @param context the record
 * @param options credential source
 */
async function resolveIdentity(context: KafkaInterceptorContext, options: GuardOptions): Promise<Identity> {
  const {guestIdentity} = requireSecurity();
  const source = typeof options.authenticator === "function" ? options.authenticator() : options.authenticator;
  if (source === undefined) {
    return guestIdentity();
  }
  const resolved = await source.authenticate(credentialOf(context, options));
  return resolved ?? guestIdentity();
}
