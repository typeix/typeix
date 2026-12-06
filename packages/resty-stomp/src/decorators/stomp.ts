import {createClassDecorator, IProvider, isArray, verifyProviders} from "@typeix/resty";
/**
 * @since 9.2.0
 * Options forwarded to the underlying `ws` server, mirroring the subset resty-ws exposes.
 */
export interface SocketOptions {
  /** length of the pending connection queue; only used when `ws` owns the http server */
  backlog?: number;
  /** track connections, which is what the mount reports as `connections` */
  clientTracking?: boolean;
  /** largest incoming WebSocket message, bytes; a `ws` default of 100 MiB applies otherwise */
  maxPayload?: number;
  /** ignored: routing comes from the controller `path`, because this package owns the upgrade */
  path?: string;
  /** enable or configure permessage-deflate */
  perMessageDeflate?: boolean | object;
  /** skip UTF-8 validation, only for fully trusted clients */
  skipUTF8Validation?: boolean;
}

/**
 * @since 9.2.0
 * @interface
 * @name IStompControllerOptions
 *
 * @description
 * Configuration for one `@StompController`.
 *
 * `path` is the WebSocket path the controller listens on, and it must differ between controllers
 * mounted on the same server: two `WebSocketServer` instances cannot share a path.
 */
export interface IStompControllerOptions {
  /** websocket path, e.g. `/stomp` */
  path?: string;
  /** per connection providers, resolved in a child injector next to `StompLink` */
  providers?: Array<IProvider | Function>;
  /** options forwarded to the underlying `ws` server */
  socketOptions?: SocketOptions;
  /**
   * Largest frame accepted, in bytes.
   *
   * Not just a limit on the body: a client can send a frame that never terminates, so this bounds
   * everything buffered while a frame is being reassembled.
   */
  maxFrameSize?: number;
  /**
   * Heart-beat this server offers, in the STOMP `cx,cy` form.
   *
   * The effective interval is negotiated with the client: the server sends at
   * `max(serverTx, clientRx)` and expects input every `max(clientTx, serverRx)`.
   */
  heartbeat?: [number, number];
}

/**
 * @since 9.2.0
 * @decorator
 * @function
 * @name StompController
 *
 * @description
 * Declare a STOMP controller.
 *
 * The class is listed in `@RootModule({controllers})` like any other controller, and
 * `pipeStomp(server, Application)` gives it a child injector per connection. That is what makes
 * `@Inject()`, `IAfterConstruct` and `Logger` behave exactly as they do for an http controller.
 *
 * @param config controller options
 *
 * @example
 * \@StompController({path: "/stomp"})
 * class ChatStompController {
 *   \@Inject() link: StompLink;
 *
 *   \@Destination("/app/chat.send")
 *   send(\@FrameBody("utf8") text: string) {
 *     this.link.send("/topic/chat", text);
 *   }
 * }
 *
 * \@RootModule({shared_providers: [], controllers: [ChatStompController]})
 * class Application {}
 */
export function StompController(config: IStompControllerOptions = {}): ClassDecorator {
  if (!isArray(config.providers)) {
    config.providers = [];
  }
  config.providers = verifyProviders(config.providers);
  return createClassDecorator(StompController, config);
}
