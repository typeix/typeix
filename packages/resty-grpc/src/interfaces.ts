import {IProvider} from "@typeix/di";
import {IMetadata} from "@typeix/metadata";

/**
 * @since 9.5.0
 * @type
 * @name GrpcRpcShape
 *
 * @description
 * The four rpc shapes, as the proto declares them.
 *
 * `requestStream` and `responseStream` are both true for bidirectional, so the shape is derivable
 * from the descriptor alone — which is what lets boot reject a `@Unary()` on a streaming rpc.
 */
export type GrpcRpcShape = "unary" | "server-stream" | "client-stream" | "bidi";

/**
 * @since 9.5.0
 * @function
 * @name shapeOf
 *
 * @description
 * The shape described by a stream pair.
 *
 * @param requestStream whether the request is a stream
 * @param responseStream whether the response is a stream
 */
export function shapeOf(requestStream: boolean, responseStream: boolean): GrpcRpcShape {
  if (requestStream && responseStream) {
    return "bidi";
  }
  if (requestStream) {
    return "client-stream";
  }
  if (responseStream) {
    return "server-stream";
  }
  return "unary";
}

/**
 * @since 9.5.0
 * @interface
 * @name GrpcHandler
 *
 * @description
 * One rpc handler of a controller, with everything boot needs to validate it.
 */
export interface GrpcHandler {
  /** metadata of the method decorator, kept for introspection */
  metadata: IMetadata;
  /** property key on the controller */
  propertyKey: string | symbol;
  /** the shape the decorator declares */
  shape: GrpcRpcShape;
  /** explicit rpc name from the decorator, when given */
  rpcName?: string;
  /** rpc resolved from the proto, filled during validation */
  rpc?: string;
  /**
   * bound by the descriptor rather than a decorator.
   *
   * Only set when `inferMethods` is on and the method carried no shape decorator.
   */
  inferred?: boolean;
}

/**
 * @since 9.5.0
 * @interface
 * @name GrpcDefinition
 *
 * @description
 * One `@GrpcController`, resolved from module metadata and validated against the descriptor.
 */
export interface GrpcDefinition {
  /** the controller provider */
  provider: IProvider;
  /** the module that declared it */
  module: IProvider;
  /** fully qualified service name, e.g. `hello.HelloService` */
  service: string;
  /** controller level providers, resolved per call */
  providers: Array<IProvider | Function>;
  /** controller level interceptors */
  interceptors: Array<any>;
  /** every rpc handler of the controller */
  handlers: Array<GrpcHandler>;
  /** every metadata record of the class, used to resolve handler parameters */
  allMetadata: Array<IMetadata>;
  /** the controller class, which `inferMethods` reads the method names from */
  prototype?: any;
}

/**
 * @since 9.5.0
 * @interface
 * @name GrpcDiscovery
 *
 * @description
 * Result of scanning the module graph.
 */
export interface GrpcDiscovery {
  /** controllers found, before validation */
  definitions: Array<GrpcDefinition>;
}
