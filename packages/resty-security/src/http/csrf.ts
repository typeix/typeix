import {randomBytes, timingSafeEqual} from "crypto";
import {CookieOptions, serializeCookie} from "./cookies";

/**
 * @since 9.2.0
 * @interface
 * @name CsrfCookieConfig
 *
 * @description
 * The cookie that carries the token.
 */
export interface CsrfCookieConfig extends CookieOptions {
  /** cookie name, defaults to `csrf` */
  name?: string;
}

/**
 * @since 9.2.0
 * @interface
 * @name CsrfConfig
 *
 * @description
 * Cross-site request forgery policy.
 *
 * Two independent checks, because either alone has a hole:
 *
 * - **Origin/Referer** catches a cross-site form POST without any token, which is the classic attack.
 * - **Double-submit token** catches a request that reached the browser through a path where `Origin`
 *   is absent or stripped.
 *
 * What this does **not** do: a synchronizer token needs server-side session state, which typeix has
 * no store for. And no CSRF scheme survives same-site XSS - that is a CSP and output-encoding problem.
 */
export interface CsrfConfig {
  /** token cookie, defaults to `csrf`, `SameSite=Lax`, `HttpOnly` off so the page can echo it */
  cookie?: CsrfCookieConfig;
  /** header carrying the token, defaults to `x-csrf-token` */
  header?: string;
  /** methods that must carry a valid token, defaults to POST/PUT/PATCH/DELETE */
  methods?: Array<string>;
  /**
   * Reject a state-changing request whose `Origin` is not allowed, defaults to `true`.
   *
   * A browser always sends `Origin` on a cross-site POST, so rejecting an absent one is correct for
   * a browser-facing API. Set `allowedOrigins` explicitly to accept a native client or a same-origin
   * call from an older browser.
   */
  checkOrigin?: boolean;
  /** origins considered same-origin; defaults to comparing against the `host` header */
  allowedOrigins?: Array<string | RegExp>;
  /** token length in bytes, defaults to 32 */
  tokenLength?: number;
}

/** Methods that need a token when the configuration does not narrow them. */
export const DEFAULT_CSRF_METHODS: ReadonlyArray<string> = ["POST", "PUT", "PATCH", "DELETE"];

const CSRF_COOKIE = "csrf";
const CSRF_HEADER = "x-csrf-token";

/**
 * @since 9.2.0
 * @function
 * @name csrfTokenOf
 *
 * @description
 * The token this request should present.
 *
 * An existing cookie is reused, so a page reload does not invalidate another open tab. A missing or
 * malformed one is replaced with a fresh random token, and `issued` tells the caller to write the
 * cookie.
 *
 * @param config the policy
 * @param cookies parsed cookies of the request
 * @returns the token and whether it has to be set
 */
export function csrfTokenOf(config: CsrfConfig, cookies: Record<string, string>): {token: string; issued: boolean} {
  const name = config.cookie?.name ?? CSRF_COOKIE;
  const existing = cookies[name];
  const length = config.tokenLength ?? 32;
  if (existing !== undefined && isWellFormed(existing, length)) {
    return {token: existing, issued: false};
  }
  return {token: randomBytes(length).toString("hex"), issued: true};
}

/**
 * @since 9.2.0
 * @function
 * @name csrfCookieHeader
 *
 * @description
 * The `set-cookie` value for a newly issued token.
 *
 * @param config the policy
 * @param token the token
 */
export function csrfCookieHeader(config: CsrfConfig, token: string): string {
  const cookie = config.cookie ?? {};
  return serializeCookie(cookie.name ?? CSRF_COOKIE, token, {
    path: cookie.path,
    maxAge: cookie.maxAge,
    secure: cookie.secure,
    sameSite: cookie.sameSite ?? "lax",
    httpOnly: cookie.httpOnly ?? false
  });
}

/**
 * @since 9.2.0
 * @interface
 * @name CsrfVerdict
 *
 * @description
 * Result of a verification.
 *
 * A single optional field rather than a discriminated union: every caller only asks `ok`, and the
 * reason exists to put a usable sentence in the denial body.
 */
export interface CsrfVerdict {
  /** whether the request may continue */
  ok: boolean;
  /** why it was refused, present only when `ok` is false */
  reason?: string;
}

/**
 * @since 9.2.0
 * @function
 * @name verifyCsrf
 *
 * @description
 * Verify a state-changing request.
 *
 * Order matters: the origin is checked first, because a cross-site form POST carries no token at all
 * and reporting "missing token" would hide the real reason.
 *
 * @param config the policy
 * @param request the request, for `origin`, `referer`, `host` and the token header
 * @param cookies parsed cookies of the request
 * @returns the verdict
 */
export function verifyCsrf(
  config: CsrfConfig,
  request: {headers: Record<string, any>; method?: string},
  cookies: Record<string, string>
): CsrfVerdict {
  const method = (request.method ?? "GET").toUpperCase();
  if (!(config.methods ?? DEFAULT_CSRF_METHODS).includes(method)) {
    return {ok: true};
  }
  if (config.checkOrigin !== false) {
    const host = headerOf(request.headers, "host");
    const origin = headerOf(request.headers, "origin");
    if (origin !== undefined && !originAllowed(config, origin, host)) {
      return {ok: false, reason: `cross-origin request from "${origin}"`};
    }
    /**
     * A same-origin fetch sends `Origin` on a POST, but a same-origin form submission and some
     * older clients send `Referer` only. Falling back keeps those working without accepting a
     * request that carries neither.
     */
    if (origin === undefined) {
      const referer = headerOf(request.headers, "referer");
      if (referer === undefined) {
        return {ok: false, reason: "missing origin"};
      }
      if (!originAllowed(config, refererOf(referer), host)) {
        return {ok: false, reason: `cross-origin request from "${referer}"`};
      }
    }
  }
  const provided = headerOf(request.headers, config.header ?? CSRF_HEADER);
  if (provided === undefined) {
    return {ok: false, reason: "missing csrf token"};
  }
  const expected = cookies[config.cookie?.name ?? CSRF_COOKIE];
  if (expected === undefined) {
    return {ok: false, reason: "missing csrf cookie"};
  }
  if (!safeEquals(provided, expected)) {
    return {ok: false, reason: "invalid csrf token"};
  }
  return {ok: true};
}

/**
 * @since 9.2.0
 * @function
 * @name originAllowed
 *
 * @description
 * Whether an origin passes the CSRF policy.
 *
 * Without `allowedOrigins` the origin is compared to the request's own `host`, which is what
 * "same-origin" means.
 *
 * @param config the policy
 * @param origin full origin or referer
 * @param host the request `host` header
 */
export function originAllowed(config: CsrfConfig, origin: string, host?: string): boolean {
  const candidates = config.allowedOrigins;
  if (candidates !== undefined) {
    return candidates.some(allowed =>
      typeof allowed === "string" ? allowed === origin : allowed.test(origin)
    );
  }
  if (host === undefined) {
    /** nothing to compare against, so the caller decided to trust it */
    return true;
  }
  return origin === `http://${host}` || origin === `https://${host}`;
}

/**
 * Whether a token looks like one this package issued: hex of the configured length.
 * @param token candidate
 * @param lengthBytes configured length in bytes
 */
function isWellFormed(token: string, lengthBytes: number): boolean {
  return new RegExp(`^[0-9a-f]{${lengthBytes * 2}}$`).test(token);
}

/**
 * Compare two tokens without leaking their common prefix length.
 * @param provided token from the header
 * @param expected token from the cookie
 */
function safeEquals(provided: string, expected: string): boolean {
  const left = Buffer.from(provided, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}

/**
 * The origin part of a referer url.
 * @param referer full referer
 */
function refererOf(referer: string): string {
  try {
    return new URL(referer).origin;
  } catch {
    return referer;
  }
}

/**
 * Read a header without caring about its casing.
 * @param headers request headers
 * @param name lower-case header name
 */
function headerOf(headers: Record<string, any>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) {
      continue;
    }
    return Array.isArray(value) ? String(value[0]) : value === undefined ? undefined : String(value);
  }
  return undefined;
}

