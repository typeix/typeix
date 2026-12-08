import {Injectable} from "@typeix/di";

/**
 * @since 9.5.0
 * @interface
 * @name GrpcControllerOptions
 *
 * @description
 * Configuration for one `@GrpcController`.
 */
export interface GrpcControllerOptions {
  /**
   * Fully qualified service name, exactly as the proto declares it under `package`.
   *
   * `package hello; service HelloService` is `"hello.HelloService"`. Without a package the name is
   * just the service, `"HelloService"`.
   */
  service: string;
  /** providers resolved in the **per call** child injector, next to the call and its metadata */
  providers?: Array<any>;
  /** interceptors applied to every rpc of this controller */
  interceptors?: Array<any>;
}

/**
 * Metadata key the controller decorator publishes under, so discovery can find it without knowing
 * the function identity across duplicated module instances.
 */
export const GRPC_CONTROLLER = "@typeix:grpc:controller";

/**
 * @since 9.5.0
 * @decorator
 * @function
 * @name GrpcController
 *
 * @description
 * Declare a gRPC controller.
 *
 * The class is listed in `@RootModule({controllers})` like any other controller, and
 * `pipeGrpc(server, Application)` builds one instance **per call** in a child injector. Per call,
 * not per connection: gRPC multiplexes thousands of calls on one socket, so per-connection state
 * would be shared between unrelated callers.
 *
 * @param options the service this controller implements
 * @returns `ClassDecorator`
 * @throws Error when `service` is missing
 *
 * @example
 * \@GrpcController({service: "hello.HelloService"})
 * class GreeterController {
 *   \@Unary()
 *   sayHello(\@GrpcMessage() request: HelloRequest): HelloReply {
 *     return {message: `Hello, ${request.name}`};
 *   }
 * }
 */
export function GrpcController(options: GrpcControllerOptions): ClassDecorator {
  if (options === null || typeof options !== "object" || typeof options.service !== "string" || options.service === "") {
    throw new Error("@GrpcController: service is required, e.g. {service: \"hello.HelloService\"}");
  }
  return (target: Function): void => {
    const metadata = {service: options.service, providers: options.providers ?? [], interceptors: options.interceptors ?? []};
    Reflect.defineMetadata(GRPC_CONTROLLER, metadata, target);
    /** `@Injectable()` is what lets the injector build the class per call */
    Injectable()(target);
  };
}

/**
 * @since 9.5.0
 * @function
 * @name grpcControllerOf
 *
 * @description
 * The controller metadata of a class, when it has one.
 *
 * @param target the class
 */
export function grpcControllerOf(target: Function): GrpcControllerOptions | undefined {
  return Reflect.getMetadata(GRPC_CONTROLLER, target) as GrpcControllerOptions | undefined;
}
