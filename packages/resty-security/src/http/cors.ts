/**
 * @since 9.2.0
 * @interface
 * @name CorsConfig
 *
 * @description
 * Cross-origin policy.
 *
 * CORS is not authorization: it tells a **browser** whether it may hand a response to script. A
 * `curl` client ignores every header below, so `@Guard` still decides who gets data.
 */
export interface CorsConfig {
  /**
   * Allowed request origins.
   *
   * `"*"` allows every origin but is **invalid together with `credentials`**, because a browser
   * refuses `Access-Control-Allow-Origin: *` on a credentialed request.
   */
  origins: "*" | Array<string | RegExp>;
  /** methods advertised on a preflight, defaults to the common set below */
  methods?: Array<string>;
  /** request headers a preflight may ask for, defaults to `content-type` and `authorization` */
  headers?: Array<string>;
  /** response headers a browser may expose to script; without it only the safe ones are readable */
  exposeHeaders?: Array<string>;
  /** allow cookies and authorization headers, which forces the origin to be echoed */
  credentials?: boolean;
  /** how long a browser may cache a preflight, in seconds */
  maxAge?: number;
}

/** Methods advertised when the configuration does not narrow them. */
export const DEFAULT_CORS_METHODS: ReadonlyArray<string> = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

/** Request headers advertised when the configuration does not narrow them. */
export const DEFAULT_CORS_HEADERS: ReadonlyArray<string> = ["content-type", "authorization"];

/**
 * @since 9.2.0
 * @function
 * @name corsHeaders
 *
 * @description
 * The headers a response must carry for one request.
 *
 * Three outcomes:
 *
 * | Request | Result |
 * |---|---|
 * | no `Origin` header | `null` - same-origin or a non-browser client, nothing to add |
 * | allowed origin | `allow-origin` echoed, plus `vary` |
 * | rejected origin | `vary` only |
 *
 * A rejected origin deliberately gets **no** `allow-origin`: the browser then withholds the response
 * from the script, which is the intended signal. Answering `*` to everyone would be worse than
 * useless here.
 *
 * @param config the policy
 * @param origin the request `origin` header, if any
 * @param method the request method
 * @param requestHeaders request headers, for a preflight's `access-control-request-headers`
 * @returns the headers to apply, or `null` when the request is not cross-origin
 */
export function corsHeaders(
  config: CorsConfig,
  origin: string | undefined,
  method: string,
  requestHeaders: Record<string, any> = {}
): Record<string, string> | null {
  if (origin === undefined || origin === "") {
    return null;
  }
  /**
   * Always, even for a rejected origin: a shared cache that keyed only on the url would otherwise
   * serve one origin's response to another.
   */
  const headers: Record<string, string> = {vary: "Origin"};
  const allowed = allowsOrigin(config, origin);
  if (!allowed) {
    return headers;
  }
  const wildcard = config.origins === "*" && config.credentials !== true;
  headers["access-control-allow-origin"] = wildcard ? "*" : origin;
  if (config.credentials === true) {
    headers["access-control-allow-credentials"] = "true";
  }
  if (method.toUpperCase() === "OPTIONS") {
    headers["access-control-allow-methods"] = (config.methods ?? DEFAULT_CORS_METHODS).join(", ");
    const requested = headerValue(requestHeaders, "access-control-request-headers");
    /**
     * Echo what the client asked for when the policy does not narrow it: a hard-coded list breaks as
     * soon as a client adds a header, and the failure is a bare preflight rejection.
     */
    headers["access-control-allow-headers"] = requested === undefined ?
      (config.headers ?? DEFAULT_CORS_HEADERS).join(", ") :
      requested;
    if (config.maxAge !== undefined) {
      headers["access-control-max-age"] = String(Math.floor(config.maxAge));
    }
  }
  if (config.exposeHeaders !== undefined && config.exposeHeaders.length > 0) {
    headers["access-control-expose-headers"] = config.exposeHeaders.join(", ");
  }
  return headers;
}

/**
 * @since 9.2.0
 * @function
 * @name allowsOrigin
 *
 * @description
 * Whether an origin passes the policy, regardless of credentials.
 *
 * @param config the policy
 * @param origin the request origin
 */
export function allowsOrigin(config: CorsConfig, origin: string): boolean {
  if (config.origins === "*") {
    return true;
  }
  return config.origins.some(allowed =>
    typeof allowed === "string" ? allowed === origin : allowed.test(origin)
  );
}

/**
 * Read a header without depending on its casing, from a headers record or a node `IncomingHttpHeaders`.
 * @param headers request headers
 * @param name lower-case header name
 */
function headerValue(headers: Record<string, any>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) {
      continue;
    }
    return Array.isArray(value) ? String(value[0]) : value === undefined ? undefined : String(value);
  }
  return undefined;
}
