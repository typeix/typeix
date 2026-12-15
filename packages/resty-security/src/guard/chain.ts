import {getRequest, getResponse, InterceptedRequest, Injector, RequestInterceptor, RouterError} from "@typeix/resty";
import {isString} from "@typeix/utils";
import {IDENTITY, IDENTITY_CONTEXT, IdentityContext} from "../identity/context";
import {Identity, guestIdentity, isIdentityValid} from "../identity/model";
import {DefaultAuthenticator} from "../identity/checkers";
import {GuardBuilder} from "../guard/builder";
import {parseCookies} from "../http/cookies";
import {CorsConfig, corsHeaders} from "../http/cors";
import {appendVary} from "../http/headers";
import {CsrfConfig, DEFAULT_CSRF_METHODS, csrfCookieHeader, csrfTokenOf, verifyCsrf} from "../http/csrf";

/**
 * The request and response types `getRequest` / `getResponse` return.
 *
 * They are declared in resty's `interfaces.ts`, which the package does not re-export, so they are
 * derived here instead of adding an export just for a type annotation.
 */
type RestyRequest = ReturnType<typeof getRequest>;
type RestyResponse = ReturnType<typeof getResponse>;

/**
 * @since 9.1.0
 * @interface
 * @name SecurityOptions
 *
 * @description
 * Everything the interceptor needs, resolved once at boot
 */
export interface SecurityOptions {
  /** the parsed rule list, first match wins */
  guards: GuardBuilder;
  /** credential source; omit it and every caller is a guest */
  authenticator?: DefaultAuthenticator;
  /** header carrying the bearer token, defaults to `authorization` */
  tokenHeader?: string;
  /** prefix inside the token header, defaults to `Bearer ` */
  tokenPrefix?: string;
  /** header used for basic login, defaults to `authorization` */
  loginHeader?: string;
  /** message returned on 401 */
  challengeMessage?: string;
  /** message returned on 403 */
  denialMessage?: string;
  /** build the guest identity, e.g. to attach attributes for open routes */
  guestFactory?: (request: any) => Identity;
  /**
   * Cross-origin policy.
   *
   * Omit it and no CORS header is written. Headers are applied before the rule decision, so a
   * `401` or a `403` carries them too — otherwise a browser sees a network error instead of the
   * status and the client cannot tell "denied" from "unreachable".
   */
  cors?: CorsConfig;
  /**
   * CSRF policy.
   *
   * Omit it and nothing is checked. A token cookie is issued on a safe method and verified on a
   * state-changing one; see `verifyCsrf` for the two checks it performs.
   */
  csrf?: CsrfConfig;
}

function readHeader(headers: any, name: string): string | undefined {
  if (headers === undefined || headers === null) {
    return undefined;
  }
  /**
   * Node lower cases incoming header names, but a test double or a proxy may not, so the lookup
   * compares lower cased keys instead of assuming either spelling.
   */
  const wanted = name.toLowerCase();
  let value: any;
  if (isString(headers[name])) {
    value = headers[name];
  } else {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === wanted) {
        value = headers[key];
        break;
      }
    }
  }
  if (isString(value)) {
    return value;
  }
  if (Array.isArray(value) && isString(value[0])) {
    return value[0];
  }
  return undefined;
}

function parseBasic(value: string): {kind: string; value: string} | undefined {
  const match = /^Basic\s+(.+)$/i.exec(value.trim());
  if (!match) {
    return undefined;
  }
  let decoded: string;
  /* istanbul ignore next: Buffer.from never throws for a base64 string, kept as a guard */
  try {
    decoded = Buffer.from(match[1], "base64").toString("utf8");
  } catch {
    return undefined;
  }
  return decoded.indexOf(":") === -1 ? undefined : {kind: "login", value: decoded};
}

function parseBearer(value: string, prefix: string): {kind: string; value: string} | undefined {
  const trimmed = value.trim();
  if (trimmed.toLowerCase().startsWith(prefix.toLowerCase().trimEnd())) {
    const token = trimmed.slice(prefix.trimEnd().length).trim();
    return token.length === 0 ? undefined : {kind: "token", value: token};
  }
  return undefined;
}

/**
 * @since 9.1.0
 * @class
 * @name GuardChain
 * @constructor
 *
 * @description
 * Application wide request interceptor: resolves an identity, then applies the rule list.
 *
 * Registered through `ServerConfig.interceptors`, which `pipeServer` reads from the root module
 * metadata, so it wraps every route including the ones registered by extension packages.
 *
 * A denial sets the status and returns a small body, which stops the handler from running. It
 * does not throw: the router re-dispatches a thrown `RouterError` to the error route, and without
 * an `@OnError` handler that lookup throws a 404 of its own and overwrites the status.
 */
export class GuardChain implements RequestInterceptor {
  /**
   * @param options the rules, credential source and response messages, resolved once at boot
   */
  constructor(private readonly options: SecurityOptions) {
  }

  /**
   * Handle one request: cross-origin and forgery checks, resolve the identity, apply the rule list
   *
   * Order matters. CORS goes first so later denials still carry readable headers; CSRF is checked
   * before the identity is resolved, because a forged request should not be authenticated at all.
   *
   * @param method the intercepted request
   * @returns the handler result, or a `{message, statusCode}` body when the request is refused
   */
  async invoke(method: InterceptedRequest): Promise<any> {
    const request = getRequest(method.injector);
    const response = getResponse(method.injector);
    const rejected = this.applyCorsAndCsrf(request, response);
    if (rejected !== undefined) {
      return rejected;
    }
    const context = method.injector.has(IDENTITY_CONTEXT) ?
      method.injector.get(IDENTITY_CONTEXT) as IdentityContext :
      this.attachContext(method.injector);

    const identity = await this.resolveIdentity(request);
    context.setIdentity(identity);
    /** the value form, so a handler can ask for the identity directly */
    if (!method.injector.has(IDENTITY)) {
      method.injector.set(IDENTITY, identity);
    }

    const guardRequest = {
      /**
       * `request.url` carries the query string, so `path == '/articles'` would fail on
       * `/articles?page=2`. The resolved route has the parsed pathname.
       */
      path: method.route.url?.pathname ?? (request.url ?? method.route.path).split("?")[0],
      method: request.method ?? method.route.method,
      params: method.route.params,
      headers: method.route.headers ?? request.headers,
      query: method.route.url?.searchParams
    };
    const guards = this.options.guards;
    const decision = typeof guards.allowsForRoute === "function" ?
      guards.allowsForRoute(method.route.rule, guardRequest, identity) :
      guards.allows(guardRequest, identity);
    if (!decision.allowed) {
      const status = identity.authenticated === true ? 403 : 401;
      const message = status === 401 ?
        (this.options.challengeMessage ?? "Unauthorized") :
        (this.options.denialMessage ?? "Forbidden");
      /**
       * The body is returned, not thrown. A thrown `RouterError` is re-dispatched by
       * `Router.requestHandler` to the error route, and with no `@OnError` handler registered that
       * lookup throws its own 404 and overwrites the status, so a denial surfaced as 404.
       * Returning a value keeps the status code and stops the handler from running.
       */
      response.statusCode = status;
      return {message, statusCode: status};
    }
    try {
      return await method.handler();
    } catch (error) {
      /**
       * A `@Guard` on the handler throws a `RouterError`. Left alone the router re-dispatches it
       * to the error route, and without an `@OnError` handler that lookup throws its own 404 and
       * overwrites the status, so a method denial would surface as 404. The chain already wraps
       * the handler, so it translates the denial into a response here.
       */
      if (error instanceof RouterError) {
        const code = error.getCode();
        response.statusCode = code;
        return {message: error.getMessage(), statusCode: code};
      }
      throw error;
    }
  }

  /**
   * Put the context on the request injector, so resolvers and services can read it
   * @param injector
   * @private
   */
  private attachContext(injector: Injector): IdentityContext {
    const context = new IdentityContext();
    injector.set(IDENTITY_CONTEXT, context);
    return context;
  }

  /**
   * Apply the cross-origin and forgery policies.
   *
   * CORS first, so every later response — including a `401`, a `403` or a CSRF denial — carries the
   * headers a browser needs to read it. Writing them only on success would turn every denial into an
   * opaque network error for the client.
   *
   * @param request the request
   * @param response the response
   * @returns a denial body when CSRF refuses the request, otherwise undefined
   * @private
   */
  private applyCorsAndCsrf(
    request: RestyRequest,
    response: RestyResponse
  ): {message: string; statusCode: number} | undefined {
    if (this.options.cors !== undefined) {
      const headers = corsHeaders(
        this.options.cors,
        readHeader(request.headers, "origin"),
        request.method as string,
        request.headers
      );
      if (headers !== null) {
        for (const [name, value] of Object.entries(headers)) {
          /**
           * `Vary` is a list, not a value: overwriting it would drop whatever a compression or
           * proxy layer put there, and a cache keys on the whole list.
           */
          if (name.toLowerCase() === "vary") {
            appendVary(response, value);
            continue;
          }
          response.setHeader(name, value);
        }
      }
    }
    return this.options.csrf === undefined ? undefined : this.checkCsrf(request, response);
  }

  /**
   * Issue the token on a safe method, verify it on a state-changing one.
   *
   * The cookie is written even when the response is later denied, which is harmless: the token is
   * only usable together with the cookie, and a client that cannot read the response cannot use it
   * either.
   *
   * @param request the request
   * @param response the response
   * @returns the denial body, or undefined when the request may continue
   * @private
   */
  private checkCsrf(request: RestyRequest, response: RestyResponse): {message: string; statusCode: number} | undefined {
    const csrf = this.options.csrf as CsrfConfig;
    const cookies = parseCookies(readHeader(request.headers, "cookie"));
    const protectedMethods = csrf.methods ?? DEFAULT_CSRF_METHODS;
    /* istanbul ignore next: node always sets `method`; the fallback keeps a hand-built request safe */
    if (!protectedMethods.includes((request.method ?? "GET").toUpperCase())) {
      const {token, issued} = csrfTokenOf(csrf, cookies);
      if (issued) {
        response.setHeader("set-cookie", csrfCookieHeader(csrf, token));
      }
      return undefined;
    }
    const verdict = verifyCsrf(csrf, {headers: request.headers, method: request.method}, cookies);
    if (verdict.ok) {
      return undefined;
    }
    const status = 403;
    response.statusCode = status;
    return {message: `Forbidden: ${verdict.reason}`, statusCode: status};
  }

  /**
   * Resolve the presented credential, falling back to the guest identity
   * @param request
   * @private
   */
  private async resolveIdentity(request: any): Promise<Identity> {
    /* istanbul ignore next: getRequest throws when no request is bound, this stays as a guard */
    const headers = request?.headers;
    const authenticator = this.options.authenticator;
    if (authenticator !== undefined) {
      const tokenHeader = readHeader(headers, this.options.tokenHeader ?? "authorization");
      if (tokenHeader !== undefined) {
        const bearer = parseBearer(tokenHeader, this.options.tokenPrefix ?? "Bearer ");
        const credential = bearer ?? parseBasic(tokenHeader);
        if (credential !== undefined) {
          let identity: Identity | null = null;
          try {
            identity = await authenticator.authenticate(credential);
          } catch {
            /**
             * A failing checker must neither authenticate the caller nor escape the guard chain:
             * an escaped exception is re-dispatched by the router and surfaces as 404.
             */
            identity = null;
          }
          if (identity !== null && identity !== undefined && isIdentityValid(identity)) {
            return identity;
          }
        }
      }
    }
    return this.options.guestFactory ? this.options.guestFactory(request) : guestIdentity();
  }
}
