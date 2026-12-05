import {getRequest, getResponse, InterceptedRequest, Injector, RequestInterceptor, RouterError} from "@typeix/resty";
import {isString} from "@typeix/utils";
import {IDENTITY, IDENTITY_CONTEXT, IdentityContext} from "../identity/context";
import {Identity, guestIdentity} from "../identity/model";
import {DefaultAuthenticator} from "../identity/checkers";
import {GuardBuilder} from "../guard/builder";

/**
 * @since 9.1.0
 * @interface
 * @name SecurityOptions
 *
 * @description
 * Everything the interceptor needs, resolved once at boot
 */
export interface SecurityOptions {
  guards: GuardBuilder;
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
  constructor(private readonly options: SecurityOptions) {
  }

  async invoke(method: InterceptedRequest): Promise<any> {
    const request = getRequest(method.injector);
    const response = getResponse(method.injector);
    const context = method.injector.has(IDENTITY_CONTEXT) ?
      method.injector.get(IDENTITY_CONTEXT) as IdentityContext :
      this.attachContext(method.injector);

    const identity = await this.resolveIdentity(request);
    context.setIdentity(identity);
    /** the value form, so a handler can ask for the identity directly */
    if (!method.injector.has(IDENTITY)) {
      method.injector.set(IDENTITY, identity);
    }

    const decision = this.options.guards.allows({
      /**
       * `request.url` carries the query string, so `path == '/articles'` would fail on
       * `/articles?page=2`. The resolved route has the parsed pathname.
       */
      path: method.route.url?.pathname ?? (request.url ?? method.route.path).split("?")[0],
      method: request.method ?? method.route.method,
      params: method.route.params,
      headers: method.route.headers ?? request.headers,
      query: method.route.url?.searchParams
    }, identity);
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
          const identity = await authenticator.authenticate(credential);
          if (identity !== null) {
            return identity;
          }
        }
      }
    }
    return this.options.guestFactory ? this.options.guestFactory(request) : guestIdentity();
  }
}
