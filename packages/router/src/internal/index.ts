/**
 * @internal
 * Internal typeix router API. Not part of the public `@typeix/router` surface.
 */
export type {
  GlobalMiddleware,
  GlobalMiddlewareContext,
  GlobalMiddlewareOwner,
  InternalGlobalMiddleware
} from "./global-middleware";
export {
  createGlobalMiddleware,
  getRegisteredGlobalMiddleware,
  registerGlobalMiddleware,
  runGlobalMiddleware
} from "./global-middleware";
