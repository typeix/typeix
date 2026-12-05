import {createClassDecorator, defineMetadata} from "@typeix/metadata";
import {APPLICATION_INTERCEPTORS} from "@typeix/resty";
import {IProvider} from "@typeix/di";
import {GuardBuilder, buildGuards} from "../guard/builder";
import {GuardChain, SecurityOptions} from "../guard/chain";
import {DefaultAuthenticator} from "../identity/checkers";
import {Identity} from "../identity/model";

/**
 * @since 9.1.0
 * @interface
 * @name SecurityConfig
 *
 * @description
 * What `@SecurityConfiguration` accepts
 */
export interface SecurityConfig {
  /** rule list, first match wins, unmatched is denied */
  guards: (builder: GuardBuilder) => void;
  /** credential resolution, optional: without it every request is a guest */
  authenticator?: DefaultAuthenticator;
  /** header carrying the bearer token, defaults to `authorization` */
  tokenHeader?: string;
  /** prefix inside the token header, defaults to `Bearer ` */
  tokenPrefix?: string;
  /** message returned on 401 */
  challengeMessage?: string;
  /** message returned on 403 */
  denialMessage?: string;
  /** build the guest identity, e.g. to attach attributes for open routes */
  guestFactory?: (request: any) => Identity;
}

/**
 * Build the interceptor instance described by a configuration
 * @param config
 */
export function createGuardChain(config: SecurityConfig): GuardChain {
  const options: SecurityOptions = {
    guards: buildGuards(config.guards),
    authenticator: config.authenticator,
    tokenHeader: config.tokenHeader,
    tokenPrefix: config.tokenPrefix,
    challengeMessage: config.challengeMessage,
    denialMessage: config.denialMessage,
    guestFactory: config.guestFactory
  };
  return new GuardChain(options);
}

/**
 * Declare identity and access rules for the application.
 *
 * Applied to the root module next to `@RootModule`. `pipeServer(server, Application)` takes no
 * configuration, so the decorator publishes the chain through metadata that `pipeServer` reads
 * and merges into `ServerConfig.interceptors`. The result is a single chain covering every
 * route, including `/docs` and `/graphql`.
 *
 * The rule list is built and parsed here, at class definition time, so an invalid rule fails at
 * boot instead of at request time.
 *
 * @decorator
 * @function
 * @name SecurityConfiguration
 *
 * @param {SecurityConfig} config
 * @returns {ClassDecorator}
 *
 * @example
 * \@SecurityConfiguration({
 *   guards: guards => guards
 *     .match("/health", "open()")
 *     .match("/docs/**", "inGrant('DEVELOPER')")
 *     .match("/articles", "may('article:write')", ["POST"])
 *     .anyRequest("identified()")
 * })
 * \@RootModule({shared_providers: [], controllers: [ArticlesController]})
 * class Application {}
 */
export function SecurityConfiguration(config: SecurityConfig): ClassDecorator {
  if (typeof config?.guards !== "function") {
    throw new Error("@SecurityConfiguration: guards is required");
  }
  const chain = createGuardChain(config);
  const decorate = createClassDecorator(SecurityConfiguration, config);
  /**
   * The chain is an instance, not a class, because it carries the parsed rules. It is published
   * as a value provider so the DI returns it as is instead of instantiating anything.
   */
  const providers: Array<IProvider> = [{provide: GuardChain, useValue: chain}];
  return (target: Function): void => {
    decorate(target);
    defineMetadata(APPLICATION_INTERCEPTORS, {interceptors: providers}, target);
  };
}
