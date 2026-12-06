import {IModuleMetadata as AIModuleMetadata} from "@typeix/modules";
import {IProvider} from "@typeix/di";
import {IMetadata} from "@typeix/metadata";
import {IStompControllerOptions} from "./decorators/stomp";

/**
 * @since 9.2.0
 * @interface
 * @name IModuleMetadata
 *
 * @description
 * Module metadata as this package reads it. Controllers are scanned for `@StompController`, exactly like
 * the websocket packages scan for their own controller decorator.
 */
export interface IModuleMetadata extends AIModuleMetadata {
  /** controllers declared by the module, scanned for `@StompController` */
  controllers?: Array<Function | IProvider>;
  /** module level path prefix, read for completeness */
  path?: string;
}

/**
 * @since 9.2.0
 * @interface
 * @name StompProvider
 *
 * @description
 * A provider together with the metadata that was declared on it.
 */
export interface StompProvider<P, M> {
  /** the provider itself */
  provider: P;
  /** metadata declared on it */
  metadata: M;
}

/**
 * @since 9.2.0
 * @interface
 * @name StompDefinition
 *
 * @description
 * One stomp controller, resolved from module metadata.
 *
 * Collected once by `getStompDefinitions` at boot, which is where a duplicate destination is reported:
 * two handlers claiming the same destination would otherwise be decided by metadata order.
 */
export interface StompDefinition {
  /** the module that declared the controller */
  module?: StompProvider<IProvider, IModuleMetadata>;
  /** the controller and its `@StompController` options */
  controller: StompProvider<IProvider, IStompControllerOptions>;
  /** every metadata record of the class, used to resolve handler parameters */
  allControllerMetadata: Array<IMetadata>;
  /** `@Destination` handlers, with their compiled destination */
  destinations: Array<IMetadata>;
  /** `@OnSubscribe` handlers, applied to a subscription before it is registered */
  subscriptions: Array<IMetadata>;
  /** `@OnUnsubscribe` handlers */
  unsubscriptions: Array<IMetadata>;
  /** `@OnConnect` handler, at most one */
  connect?: IMetadata;
  /** `@OnDisconnect` handler, at most one */
  disconnect?: IMetadata;
  /** `@OnStompError` handler, at most one */
  error?: IMetadata;
}
