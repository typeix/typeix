import {Injector} from "@typeix/di";
import {
  Body,
  createRouteHandler,
  getRequest,
  getResponse,
  getTelemetry,
  IRouteHandler,
  IResolvedRoute,
  RouteDefinition,
  ServerConfig
} from "@typeix/resty";
import {isString} from "@typeix/utils";
import {AiContext, AIModel} from "../decorators/params";
import {AiEngine} from "../engine";
import {aiSdk} from "../helpers/sdk";
import {
  AI_CONTEXT,
  AI_MESSAGES_PARAM,
  AI_OPTIONS,
  AI_PROMPT_PARAM,
  AI_SCOPE,
  AiChatOptions,
  AiRequestContext,
  AIServerConfig,
  SECURITY_IDENTITY
} from "../interfaces";
import {AiModelRegistry} from "../models/registry";
import {AiToolScope} from "../session/scope";
import {AiUsageTracker} from "../session/usage";
import {reportError} from "./errors";
import {isStreamResult, pipeStream} from "./stream";

/**
 * @since 9.6.0
 * @interface
 * @name AIRouteServices
 *
 * @description
 * What one AI route needs, built once at boot and shared by every route.
 */
export interface AIRouteServices {
  registry: AiModelRegistry;
  engine: AiEngine;
  usage: AiUsageTracker;
  config: AIServerConfig;
  logger: any;
  moduleInjector: any;
  /** resty's own configuration, so the global interceptor chain covers the AI routes */
  serverConfig?: ServerConfig;
}

/**
 * @since 9.6.0
 * @interface
 * @name AIRouteInput
 *
 * @description
 * One route `pipeAI` is about to register.
 */
export interface AIRouteInput {
  /** the resty route definition of the method */
  definition: RouteDefinition;
  /** `"chat"` streams, `"complete"` buffers */
  kind: "chat" | "complete";
  /** the options the method decorator declared */
  options: AiChatOptions;
  /** the path the route is registered under */
  path: string;
}

/**
 * @since 9.6.0
 * @function
 * @name createAIRouteHandler
 *
 * @description
 * The handler of one AI route.
 *
 * It wraps resty's own route handler rather than replacing it, which is what keeps the framework's
 * behaviour: the global, controller and method interceptors run, `@Body()` is decoded after them,
 * and the controller is built per request. What is added around that call is everything a streaming
 * endpoint needs and a JSON endpoint does not:
 *
 * - an abort signal wired to the client disconnect, so a generation stops when the caller leaves
 * - a request scope for the tool instances, destroyed on `finish` and on `close`
 * - the decision between streaming and serialising, made on what the method returned
 * - error framing that knows whether the headers are still changeable
 *
 * The wrapper never writes a body of its own for a failure that happened before the stream started:
 * it sets the status and returns a value, and the router serialises it like any other result.
 *
 * @param input the route
 * @param services the boot built services
 * @returns a resty route handler
 */
export function createAIRouteHandler(input: AIRouteInput, services: AIRouteServices): IRouteHandler {
  const inner = createRouteHandler(input.definition, services.serverConfig);
  const {model, system, tools, stream: wire, ...generation} = input.options;
  /** `path` routes the request, it is not a generation setting the sdk would understand */
  delete (generation as Record<string, any>).path;
  /**
   * Every parameter record of the class is in `allControllerMetadata`, including the ones of the
   * other methods, so each lookup is narrowed to the method this route serves. Without it the
   * `chat` route would resolve a `@Prompt()` parameter that belongs to `complete` - a token the
   * body decoder never publishes for this route.
   */
  const methodKey = input.definition.method.propertyKey;
  const modelParams = input.definition.allControllerMetadata
    .filter(item => item.decorator === AIModel && item.propertyKey === methodKey);
  const contextParams = input.definition.allControllerMetadata
    .filter(item => item.decorator === AiContext && item.propertyKey === methodKey);
  const messagesToken = bodyTokenOf(input.definition, AI_MESSAGES_PARAM, methodKey);
  const promptToken = bodyTokenOf(input.definition, AI_PROMPT_PARAM, methodKey);
  const routeLabel = `${input.kind === "chat" ? "chat" : "complete"} ${input.path}`;

  return async (injector: Injector, route: IResolvedRoute): Promise<any> => {
    const request = getRequest(injector);
    const response = getResponse(injector);
    const controller = new AbortController();
    const scope = new AiToolScope(services.moduleInjector, request, response);
    const context: AiRequestContext = {
      request,
      response,
      injector,
      route,
      abortSignal: controller.signal,
      method: route?.method,
      /**
       * `route.url` is a parsed `URI`, not a string - reading it as one would put
       * `[object Object]` into the context and into every log line that carries it.
       */
      url: route?.url?.pathname ?? "",
      /**
       * A lazy read: the guard chain of @typeix/resty-security runs inside resty's interceptor
       * chain, so the identity is not on the injector yet when this context is built.
       */
      identity: (): any => injector.has(SECURITY_IDENTITY) ? injector.get(SECURITY_IDENTITY) : undefined
    };
    injector.set(AI_CONTEXT, context);
    injector.set(AI_SCOPE, scope);
    injector.set(AI_OPTIONS, {...input.options, path: input.path, kind: input.kind});
    for (const record of modelParams) {
      injector.set(record.args.token, services.registry.languageModel(record.args.id ?? model));
    }
    for (const record of contextParams) {
      injector.set(record.args.token, context);
    }

    const refusal = checkBodySize(request, response, services.config);
    if (refusal !== undefined) {
      scope.destroy();
      return refusal;
    }

    /**
     * `close` fires both when the response finished and when the client went away. Only the second
     * case is an abort, and `writableEnded` is what tells them apart.
     */
    const onClose = (): void => {
      if (!response.writableEnded) {
        controller.abort();
      }
    };
    const cleanup = (): void => scope.destroy();
    response.once("close", onClose);
    response.once("finish", cleanup);
    response.once("close", cleanup);

    let span: any;
    try {
      const telemetry: any = getTelemetry(injector);
      if (telemetry !== undefined && typeof telemetry.startSpan === "function") {
        span = telemetry.startSpan(`ai.${input.kind} ${input.path}`, {
          kind: "server",
          attributes: {
            "http.route": input.path,
            "ai.route": routeLabel,
            "ai.kind": input.kind,
            "ai.model": model,
            "typeix.handler": String(methodKey)
          }
        });
      }
    } catch {
      /** telemetry must never block a request */
    }

    try {
      const result = await inner(injector, route);
      if (isStreamResult(result)) {
        await pipeStream(aiSdk(), result, response, pipeOptions(services, wire, context));
        return undefined;
      }
      if (input.kind === "chat" && result === undefined) {
        const call = await services.engine.stream({
          model,
          messages: messagesToken === undefined ? undefined : injector.get(messagesToken),
          prompt: promptToken === undefined ? undefined : injector.get(promptToken),
          system,
          scope,
          only: tools,
          route: routeLabel,
          abortSignal: controller.signal,
          ...generation
        });
        await pipeStream(aiSdk(), call, response, pipeOptions(services, wire, context));
        return undefined;
      }
      try {
        span?.setAttribute?.("http.response.status_code", response.statusCode);
        span?.setStatus?.({code: "ok"});
      } catch {
        /** ignore telemetry failures */
      }
      return result;
    } catch (error) {
      try {
        span?.recordException?.(error);
        span?.setStatus?.({code: "error", message: error instanceof Error ? error.message : String(error)});
      } catch {
        /** ignore telemetry failures */
      }
      const report = reportError(error, {
        masking: services.config.errorMasking,
        maskedMessage: services.config.maskedMessage,
        route: routeLabel,
        logger: services.logger
      });
      /**
       * Once the first chunk is out the status is gone with it. Writing a second body would corrupt
       * the stream, so the failure is reported in band by the stream itself and nothing else is
       * returned here - every branch of the router write is guarded by `!writableEnded`.
       */
      if (response.headersSent || response.writableEnded) {
        return undefined;
      }
      response.statusCode = report.status;
      return {message: report.message, statusCode: report.status, correlationId: report.correlationId};
    } finally {
      try {
        span?.end?.();
      } catch {
        /** ignore telemetry failures */
      }
      response.removeListener("close", onClose);
      scope.destroy();
    }
  };
}

/**
 * The options the stream is written with.
 *
 * @param services the boot built services
 * @param wire the wire format of the route
 * @param context the request context, used for nothing but the logger binding
 */
function pipeOptions(services: AIRouteServices, wire: "ui" | "text", context: AiRequestContext): any {
  return {
    mode: wire ?? services.config.stream ?? "ui",
    masking: services.config.errorMasking === true,
    maskedMessage: services.config.maskedMessage,
    onError: (error: unknown): void => {
      services.logger?.error(
        `[resty-ai] ${context.method} ${context.url} failed mid stream: ` +
        `${error instanceof Error ? error.stack ?? error.message : String(error)}`
      );
    }
  };
}

/**
 * The token of a payload parameter, found by its prefix.
 *
 * `@Messages()` and `@Prompt()` are recorded as resty `Body` parameters - that is what makes the
 * payload be read after the interceptors - so they are found the same way resty finds them.
 *
 * @param definition the route definition
 * @param prefix the token prefix of the decorator
 * @param propertyKey the method this route serves
 */
function bodyTokenOf(definition: RouteDefinition, prefix: string, propertyKey: string | symbol): string | undefined {
  const record = definition.allControllerMetadata.find(item =>
    item.decorator === Body && item.propertyKey === propertyKey &&
    isString(item.args?.token) && item.args.token.startsWith(prefix));
  return record?.args?.token;
}

/**
 * Refuse a payload the application said is too large.
 *
 * Checked against the declared length before anything is buffered. A chunked request declares no
 * length and is left to the per parameter `limit` of `@Messages()`, which the body decoder applies
 * while reading.
 *
 * @param request the incoming request
 * @param response the response a refusal is written to
 * @param config the effective configuration
 * @returns a refusal body, or `undefined` when the request may continue
 */
function checkBodySize(request: any, response: any, config: AIServerConfig): any {
  const max = config.limits?.maxBodyBytes;
  if (max === undefined) {
    return undefined;
  }
  const header = request?.headers?.["content-length"];
  const length = Number(Array.isArray(header) ? header[0] : header);
  if (!Number.isFinite(length) || length <= max) {
    return undefined;
  }
  const message = `@typeix/resty-ai: payload of ${length} bytes exceeds the limit of ${max}`;
  response.statusCode = 413;
  return {message, statusCode: 413};
}
