/**
 * @since 9.5.0
 * @interface
 * @name CallContext
 *
 * @description
 * What an interceptor sees about one rpc.
 */
export interface CallContext {
  /** the rpc path, `/pkg.Service/Method` */
  path: string;
  /** incoming metadata */
  metadata: any;
  /** the grpc-js call, which carries `cancelled` and `getDeadline` */
  call: any;
  /** the resolved rpc name, e.g. `SayHello` */
  rpc?: string;
}

/**
 * @since 9.5.0
 * @type
 * @name GrpcInterceptor
 *
 * @description
 * A function that runs around one rpc.
 *
 * Returning a value replaces the reply; throwing rejects the call, and the thrown value goes through
 * the same status mapping as a handler throw — so a `GrpcError` reaches the client intact.
 *
 * ```ts
 * const timing: GrpcInterceptor = async (context, next) => {
 *   const started = Date.now();
 *   try {
 *     return await next();
 *   } finally {
 *     log(`${context.path} took ${Date.now() - started}ms`);
 *   }
 * };
 * ```
 */
export type GrpcInterceptor = (context: CallContext, next: () => Promise<any>) => Promise<any>;

/**
 * @since 9.5.0
 * @function
 * @name applyInterceptors
 *
 * @description
 * Run a handler through a list of interceptors, outermost first.
 *
 * The same shape as resty's request pipeline: application wide, then controller, then method. The
 * innermost link is what calls the handler, so an interceptor can time it, cache the answer, or
 * refuse the call before any controller method runs.
 *
 * @param interceptors the interceptors, in application order
 * @param context what the call provides
 * @param handler the innermost call
 */
export function applyInterceptors(
  interceptors: Array<GrpcInterceptor>,
  context: CallContext,
  handler: () => Promise<any>
): Promise<any> {
  return interceptors.reduceRight<() => Promise<any>>(
    (next, interceptor) => () => interceptor(context, next),
  handler
  )();
}
