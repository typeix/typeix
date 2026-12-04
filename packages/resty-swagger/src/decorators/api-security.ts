import {createMethodDecorator} from "@typeix/metadata";

/**
 * @since 9.0.0
 * @interface
 * @name ApiSecurityOptions
 *
 * @description
 * Security requirement options
 */
export interface ApiSecurityOptions {
  name: string;
  scopes?: Array<string>;
}

/**
 * Attach a security requirement to an endpoint
 * @decorator
 * @function
 * @name ApiSecurity
 *
 * @param {ApiSecurityOptions|string} options
 * @param {Array<string>} scopes
 * @returns {MethodDecorator}
 */
export function ApiSecurity(options: ApiSecurityOptions | string, scopes: Array<string> = []): MethodDecorator {
  const name = typeof options === "string" ? options : options.name;
  const requirements = typeof options === "string" ? scopes : (options.scopes ?? scopes);
  return createMethodDecorator(ApiSecurity, {name, scopes: requirements});
}

/**
 * Shortcut for a bearer token requirement, the `bearer` scheme is registered automatically
 * @decorator
 * @function
 * @name ApiBearerAuth
 *
 * @param {string} name security scheme name
 * @returns {MethodDecorator}
 */
export function ApiBearerAuth(name = "bearer"): MethodDecorator {
  return ApiSecurity({name, scopes: []});
}
