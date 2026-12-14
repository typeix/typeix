import {Injector, verifyProviders} from "@typeix/di";
import {getTelemetry, runInTelemetrySpan} from "@typeix/resty";
import {Metadata, ServerUnaryCall, ServerWritableStream, ServerDuplexStream} from "@grpc/grpc-js";
import {GrpcDefinition, GrpcHandler} from "../interfaces";
import {ErrorMasking, MaskedStatus, toStatus} from "./status";
import {CallScope, resolveArguments, scopeProviders} from "./params";
import {CallContext, GrpcInterceptor, applyInterceptors} from "../interceptors/chain";

/**
 * @since 9.5.0
 * @interface
 * @name BinderDependencies
 *
 * @description
 * What the binder needs from the host.
 */
export interface BinderDependencies {
  /**
   * the module injector a per call injector is a child of.
   *
   * A `ModuleInjector` (the object `createModuleInjector` returns) is accepted as well as a plain
   * `Injector`: the per call child has to hang off the **module's** injector, because
   * `createAndResolveChild` calls `parent.addChild`, which only an `Injector` has.
   */
  moduleInjector: any;
  /** masking mode for an unexpected throw */
  errorMasking?: ErrorMasking;
  /** logger, for a handler that throws after the reply was sent */
  logger?: {error(value: any): void};
  /** application wide interceptors, run before the controller's own */
  interceptors?: Array<GrpcInterceptor>;
}

/**
 * @since 9.5.0
 * @function
 * @name buildServiceImplementation
 *
 * @description
 * Turn one controller definition into the object `grpc-js` expects for a service.
 *
 * Every rpc handler is wrapped in the same three steps: build a per call injector, resolve the
 * handler's arguments, and translate whatever comes out into the transport's protocol — a reply, an
 * iteration, or a status. That wrapping is the only place that knows about grpc-js; a controller
 * never sees a callback.
 *
 * A new injector per **call**, not per connection: gRPC multiplexes thousands of calls over one
 * socket, so per-connection state would be shared between unrelated callers. The injector is
 * destroyed when the call ends, however it ends.
 *
 * @param definition the validated controller
 * @param dependencies host services
 * @returns the implementation map, keyed by rpc name
 */
export function buildServiceImplementation(
  definition: GrpcDefinition,
  dependencies: BinderDependencies
): Record<string, any> {
  const implementation: Record<string, any> = {};
  const providers = verifyProviders(definition.providers);
  for (const handler of definition.handlers) {
    if (handler.rpc === undefined) {
      continue;
    }
    implementation[handler.rpc] = wrap(handler, definition, providers, dependencies);
  }
  return implementation;
}

/**
 * Wrap one handler into the function shape its rpc requires.
 * @param handler the handler
 * @param definition the controller
 * @param providers controller providers, fresh per call
 * @param dependencies host services
 */
function wrap(
  handler: GrpcHandler,
  definition: GrpcDefinition,
  providers: Array<any>,
  dependencies: BinderDependencies
): any {
  switch (handler.shape) {
    case "unary":
      return unaryHandler(handler, definition, providers, dependencies);
    case "server-stream":
      return serverStreamHandler(handler, definition, providers, dependencies);
    case "client-stream":
      return clientStreamHandler(handler, definition, providers, dependencies);
    case "bidi":
      return bidiHandler(handler, definition, providers, dependencies);
    default:
      return undefined;
  }
}

/**
 * Create the per call injector, run the handler, destroy the injector.
 *
 * @param handler the handler
 * @param definition the controller
 * @param providers controller providers
 * @param dependencies host services
 * @param scope what the call provides
 * @param invoke receives the controller and its resolved arguments
 */
async function run(
  handler: GrpcHandler,
  definition: GrpcDefinition,
  providers: Array<any>,
  dependencies: BinderDependencies,
  scope: CallScope,
  invoke: (controller: any, args: Array<any>) => Promise<any>
): Promise<any> {
  /**
   * Application wide interceptors first, then the controller's: the same order resty uses for an
   * http request, so an interceptor can be written once for both transports.
   */
  const interceptors: Array<GrpcInterceptor> = [
    ...(dependencies.interceptors ?? []),
    ...(definition.interceptors ?? [])
  ];
  const context: CallContext = {
    /**
     * A real path, built from the service and the rpc: `/vault.VaultService/Stats`. A rule such as
     * `.match("/vault.VaultService/**", …)` compares against this, so it has to be interpolated —
     * a literal `"${…}"` would make every path rule silently match nothing.
     */
    path: `/${definition.service}/${handler.rpc ?? String(handler.propertyKey)}`,
    metadata: scope.metadata,
    call: scope.call,
    rpc: handler.rpc
  };
  const parentInjector = parentInjectorOf(dependencies, definition);
  const telemetry = getTelemetry(parentInjector) ?? getTelemetry(dependencies.moduleInjector);
  return runInTelemetrySpan(
    telemetry,
    `grpc ${definition.service}/${handler.rpc ?? String(handler.propertyKey)}`,
    {
      kind: "server",
      attributes: {
        "rpc.system": "grpc",
        "rpc.service": definition.service,
        "rpc.method": handler.rpc ?? String(handler.propertyKey),
        "typeix.grpc.controller": definition.prototype?.name
      }
    },
    async () => applyInterceptors(interceptors, context, async () => {
      const injector = await Injector.createAndResolveChild(
        parentInjector,
        definition.provider,
        [...scopeProviders(scope), ...providers]
      );
      try {
        const controller = injector.get(definition.provider.provide);
        const args = resolveArguments(injector, definition.allMetadata, handler.propertyKey);
        return await invoke(controller, args);
      } finally {
        injector.destroy();
      }
    })
  );
}

/**
 * One request, one reply.
 * @param handler the handler
 * @param definition the controller
 * @param providers controller providers
 * @param dependencies host services
 */
function unaryHandler(
  handler: GrpcHandler,
  definition: GrpcDefinition,
  providers: Array<any>,
  dependencies: BinderDependencies
): any {
  return async (call: ServerUnaryCall<any, any>, callback: (error: any, value?: any) => void): Promise<void> => {
    /** a client can cancel between the request arriving and the reply; the callback must still run */
    let answered = false;
    const answer = (error: any, value?: any): void => {
      if (answered) {
        dependencies.logger?.error({message: "grpc handler completed twice", rpc: handler.rpc });
        return;
      }
      answered = true;
      callback(error, value);
    };
    try {
      const value = await run(handler, definition, providers, dependencies, {
        message: call.request,
        metadata: call.metadata,
        call,
        method: handler,
        deadline: deadlineOf(call)
      }, async (controller, args) => Reflect.get(controller, handler.propertyKey).apply(controller, args));
      answer(null, value);
    } catch (error) {
      answer(statusError(toStatus(error, dependencies.errorMasking)));
    }
  };
}

/**
 * One request, many replies.
 *
 * An `AsyncIterable` return value is written item by item; a plain value is written once. A throw
 * mid-iteration keeps the items already sent and then sets the status, which is what a gRPC client
 * expects from a stream.
 *
 * @param handler the handler
 * @param definition the controller
 * @param providers controller providers
 * @param dependencies host services
 */
function serverStreamHandler(
  handler: GrpcHandler,
  definition: GrpcDefinition,
  providers: Array<any>,
  dependencies: BinderDependencies
): any {
  return async (call: ServerWritableStream<any, any>): Promise<void> => {
    try {
      const produced = await run(handler, definition, providers, dependencies, {
        message: call.request,
        metadata: call.metadata,
        call,
        method: handler,
        deadline: deadlineOf(call)
      }, async (controller, args) => Reflect.get(controller, handler.propertyKey).apply(controller, args));
      if (isAsyncIterable(produced)) {
        for await (const item of produced) {
          if (call.cancelled) {
            return;
          }
          call.write(item);
        }
      } else if (produced !== undefined) {
        call.write(produced);
      }
      call.end();
    } catch (error) {
      /** `emit('error')` is how a `ServerWritableStream` reports a status; `destroy` would not */
      call.emit("error", statusError(toStatus(error, dependencies.errorMasking)));
    }
  };
}

/**
 * Many requests, one reply.
 *
 * The handler receives the request stream as an `AsyncIterable`, so a large upload is never held in
 * memory: messages are decoded as they arrive.
 *
 * @param handler the handler
 * @param definition the controller
 * @param providers controller providers
 * @param dependencies host services
 */
function clientStreamHandler(
  handler: GrpcHandler,
  definition: GrpcDefinition,
  providers: Array<any>,
  dependencies: BinderDependencies
): any {
  return async (call: ServerWritableStream<any, any>, callback: (error: any, value?: any) => void): Promise<void> => {
    try {
      const value = await run(handler, definition, providers, dependencies, {
        messages: streamOf(call),
        metadata: call.metadata,
        call,
        method: handler,
        deadline: deadlineOf(call)
      }, async (controller, args) => Reflect.get(controller, handler.propertyKey).apply(controller, args));
      callback(null, value);
    } catch (error) {
      callback(statusError(toStatus(error, dependencies.errorMasking)));
    }
  };
}

/**
 * Many requests, many replies.
 *
 * The handler receives the duplex call and owns it — the only way to use trailers, cancellation or
 * manual flow control. The injector still follows the call's lifetime, so `IAfterConstruct` and
 * `@Inject()` behave as on any other rpc.
 *
 * @param handler the handler
 * @param definition the controller
 * @param providers controller providers
 * @param dependencies host services
 */
function bidiHandler(
  handler: GrpcHandler,
  definition: GrpcDefinition,
  providers: Array<any>,
  dependencies: BinderDependencies
): any {
  return async (call: ServerDuplexStream<any, any>): Promise<void> => {
    try {
      await run(handler, definition, providers, dependencies, {
        messages: streamOf(call),
        metadata: call.metadata,
        call,
        method: handler,
        deadline: deadlineOf(call)
      }, async (controller, args) => Reflect.get(controller, handler.propertyKey).apply(controller, args));
    } catch (error) {
      call.destroy(statusError(toStatus(error, dependencies.errorMasking)));
    }
  };
}

/**
 * The injector a per call child hangs off.
 *
 * `getInjector(module)` is what a `ModuleInjector` offers; a plain `Injector` is used as it is, which
 * is what a unit test passes.
 *
 * @param dependencies host services
 * @param definition the controller, for its module
 */
function parentInjectorOf(dependencies: BinderDependencies, definition: GrpcDefinition): Injector {
  const moduleInjector = dependencies.moduleInjector;
  if (typeof moduleInjector?.getInjector === "function") {
    return moduleInjector.getInjector(definition.module.provide) as Injector;
  }
  return moduleInjector as Injector;
}

/**
 * Turn a masked status into the error `grpc-js` understands.
 * @param status the masked status
 */
function statusError(status: MaskedStatus): Error & {code: number; details?: string} {
  const error = new Error(status.message) as Error & {code: number; details?: string};
  error.code = status.code;
  if (status.details !== undefined && status.details.length > 0) {
    error.details = status.details.map(item => item.value.toString("utf8")).join("\n");
  }
  return error;
}

/** `setTimeout` overflows above this, so a longer deadline simply gets no timer. */
const MAX_TIMEOUT = 2 ** 31 - 1;

/**
 * An `AbortSignal` that fires when the call is cancelled **or** its deadline passes.
 *
 * Both halves matter and only one is free: `cancelled` is an event grpc-js emits, while a deadline
 * is a timestamp the server has to watch itself. Without the timer a handler keeps working after
 * the client has given up — the client sees `DEADLINE_EXCEEDED` and the server burns the work
 * anyway, which is the opposite of what a deadline is for.
 *
 * @param call the grpc-js call
 */
function deadlineOf(call: any): AbortSignal {
  const controller = new AbortController();
  if (call.cancelled) {
    controller.abort();
    return controller.signal;
  }
  call.once("cancelled", () => controller.abort());
  const deadline = typeof call.getDeadline === "function" ? call.getDeadline() : undefined;
  if (deadline === undefined) {
    return controller.signal;
  }
  const remaining = relativeTimeout(deadline);
  /** a deadline beyond the timer range, or already past, needs no timer of its own */
  if (remaining > 0 && remaining < MAX_TIMEOUT) {
    const timer = setTimeout(() => controller.abort(), remaining);
    timer.unref?.();
    controller.signal.addEventListener("abort", () => clearTimeout(timer));
  }
  return controller.signal;
}

/**
 * Milliseconds left until a deadline.
 *
 * `Deadline` is `Date | number`; a number is epoch milliseconds, as `CallOptions.deadline` accepts
 * either. Computed here rather than imported from a `build/src` path, which is not public.
 *
 * @param deadline the call deadline
 */
function relativeTimeout(deadline: Date | number): number {
  const at = typeof deadline === "number" ? deadline : deadline.getTime();
  return Math.max(0, at - Date.now());
}

/**
 * The incoming message stream of a client-streaming call.
 *
 * `grpc-js` gives a callback based `Readable`; `Symbol.asyncIterator` is what a handler can
 * `for await` over, so the adapter is the whole translation.
 *
 * @param call the grpc-js call
 */
function streamOf(call: any): AsyncIterable<unknown> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<unknown> {
      return call[Symbol.asyncIterator]();
    }
  };
}

/**
 * Whether a value can be iterated asynchronously.
 * @param value the candidate
 */
function isAsyncIterable(value: any): value is AsyncIterable<unknown> {
  return value !== null && typeof value === "object" && typeof value[Symbol.asyncIterator] === "function";
}

/**
 * @since 9.5.0
 * @function
 * @name callMetadata
 *
 * @description
 * The `Metadata` grpc-js hands a call, exposed so a test can build a scope without a socket.
 *
 * @param values entries to set
 */
export function callMetadata(values: Record<string, string> = {}): Metadata {
  const metadata = new Metadata();
  for (const [key, value] of Object.entries(values)) {
    metadata.set(key, value);
  }
  return metadata;
}

