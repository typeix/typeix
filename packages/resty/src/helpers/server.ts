import {
  CONNECT, Controller,
  DELETE,
  GET,
  HEAD,
  IControllerMetadata,
  IModuleMetadata,
  OnError,
  OPTIONS,
  PATCH,
  POST,
  PUT,
  TRACE
} from "../decorators";
import {Injector, IProvider, shiftLeft, SyncInjector, verifyProvider, verifyProviders} from "@typeix/di";
import {inArray, isArray, isDefined, isFalsy, isTruthy, isUndefined} from "@typeix/utils";
import {Module, ModuleInjector, SyncModuleInjector} from "@typeix/modules";
import {getClassMetadata, IMetadata} from "@typeix/metadata";
import {
  InterceptedRequest,
  INTERCEPTOR_METHOD,
  ResolvedInterceptor, RestyRequest, RestyResponse,
  RouteDefinition,
  RouteMethodDefinition
} from "../interfaces";
import {IncomingMessage, ServerResponse} from "http";
import {Http2ServerRequest, Http2ServerResponse} from "http2";
import {IResolvedRoute, IRouteHandler, isWebReadableStream, isWebResponse, ROUTE_INFO, RouterError} from "@typeix/router";
import {FakeIncomingMessage, FakeServerResponse} from "./mocks";
import {ServerConfig} from "../servers/server";
import {PATH_PARAM} from "../decorators/path-param";
import {Body} from "../decorators/body-param";
import {Query} from "../decorators/query-param";
import {ResponseSchema} from "../decorators/response-schema";
import {REQUEST_INTERCEPTORS} from "../interceptors/request";
import {resolveBodyParams} from "../interceptors/body";
import {resolveQueryParams} from "../interceptors/query";
import {validateStandardSchema} from "../schema";

const REST_DECORATORS = [GET, HEAD, POST, PUT, DELETE, CONNECT, OPTIONS, TRACE, PATCH, OnError];

/**
 * Return method decorator
 * @param method
 */
export function getMethodDecorator(method: string) {
  return REST_DECORATORS.find(item => item.name.toLowerCase() === method.toLowerCase());
}

/**
 * @since 7.0.0
 * @function
 * @name getMethodParams
 * @param allMetadata
 * @param methodName
 */
export function getMethodParams(allMetadata: Array<IMetadata>, methodName: string | symbol): Array<any> {
  /**
   * The design:paramtypes array belongs to reflect-metadata and is shared by every reader of
   * the controller, including resty-ws and the openapi/graphql generators. Splicing it would
   * rewrite the declared types with inject tokens, so the resolved list is built by copy.
   */
  const declared = allMetadata.find(item =>
    item.propertyKey === methodName && item.metadataKey === "design:paramtypes"
  )?.args;
  const actionParams = isArray(declared) ? declared.slice() : [];
  allMetadata.filter(item => item.propertyKey === methodName && item.type === "parameter").forEach(item => {
    if (isDefined(item.args.token)) {
      if (actionParams.length > 0) {
        actionParams.splice(item.paramIndex ?? actionParams.length, 1, item.args.token);
      } else {
        actionParams.push(item.args.token);
      }
    }
  });
  return actionParams;
}


/**
 * The declared parameter types of one method.
 *
 * `design:paramtypes` is the array `emitDecoratorMetadata` writes; it is shared by resty-ws, swagger
 * and graphql, so it is read, never written.
 *
 * @param allMetadata every metadata record of the controller
 * @param methodName the method
 */
export function getDeclaredParamTypes(allMetadata: Array<IMetadata>, methodName: string | symbol): Array<Function> {
  const declared = allMetadata.find(item =>
    item.propertyKey === methodName && item.metadataKey === "design:paramtypes"
  )?.args;
  return isArray(declared) ? declared : [];
}

/**
 * @since 7.0.0
 * @function
 * @name createRouteDefinition
 * @param {string} method
 * @param {Function | IProvider} controller
 * @param {Function | IProvider} module
 * @returns {RouteDefinition}
 *
 * @description
 * Creates IRouteDefinition which is used by createRouteHandler in dynamic router
 */
export function createRouteDefinition(
  method: RouteMethodDefinition,
  controller: Function | IProvider,
  module?: Function | IProvider
): RouteDefinition {
  const controllerProvider = verifyProvider(controller);
  const allControllerMetadata = Injector.Sync.getAllMetadataForTarget(controllerProvider);
  const controllerMetadata: IControllerMetadata = allControllerMetadata.find(item => item.decorator === Controller)?.args;
  const methodDecorator: IMetadata | undefined = allControllerMetadata.find(item =>
    item.propertyKey === method.name && item.type === "method" && item.decorator === method.decorator
  );
  if (methodDecorator === undefined) {
    throw new RouterError(
      `${method.name.toUpperCase()} decorator must be defined on controller ${controllerProvider.provide.name}`,
      500
    );
  }
  const moduleProvider = isFalsy(module) || module === undefined ? undefined : verifyProvider(module);
  return {
    module: moduleProvider === undefined ? undefined : {
      provider: moduleProvider,
      metadata: getClassMetadata(Module, moduleProvider.provide)?.args
    },
    controller: {
      provider: controllerProvider,
      metadata: controllerMetadata
    },
    allControllerMetadata,
    method: methodDecorator
  };
}

/**
 * @since 7.0.0
 * @function
 * @name getRouteDefinitions
 * @param {ModuleInjector} moduleInjector ModuleInjector
 * @returns {ModuleInjector}
 *
 * @description
 * Use httpServer function to httpServer an Module.
 */
export function getRouteDefinitions(moduleInjector: SyncModuleInjector | ModuleInjector): Array<RouteDefinition> {
  let routeDefinitions: Array<RouteDefinition> = [];
  moduleInjector.getAllMetadata().forEach((moduleMetadata: IModuleMetadata, module: Function) => {
    verifyProviders(moduleMetadata.controllers ?? [])
      .filter((provider: IProvider) => Injector.Sync.getAllMetadataForTarget(provider).find(item => item.decorator === Controller))
      .forEach((provider: IProvider) => {
        let allControllerMetadata = Injector.Sync.getAllMetadataForTarget(provider);
        let controllerMetadata: IControllerMetadata = allControllerMetadata.find(item => item.decorator === Controller)?.args;
        allControllerMetadata
          .filter(item => inArray(REST_DECORATORS, item.decorator))
          .forEach(method => {
            routeDefinitions.push({
              module: {
                provider: verifyProvider(module),
                metadata: moduleMetadata
              },
              controller: {
                provider,
                metadata: controllerMetadata
              },
              allControllerMetadata,
              method
            });
          });
      });
  });
  return routeDefinitions;
}

/**
 * Get Route Path
 * @param definition
 * @param modulePath
 */
export function getRoutePath(definition: RouteDefinition, modulePath = "/"): string {
  const parts: Array<any> = [];
  for (const value of [modulePath, definition.controller.metadata.path, definition.method.args.path]) {
    if (typeof value === "string") {
      parts.push(...value.split("/"));
    }
  }
  return `/${parts.filter(isTruthy).join("/")}`;
}

/**
 * Get Request from injector
 * @param injector
 */
export function getRequest(injector: Injector | SyncInjector): RestyRequest {
  return injector.has(Http2ServerRequest) ? injector.get(Http2ServerRequest) : injector.has(FakeIncomingMessage) ?
    injector.get(FakeIncomingMessage) : injector.get(IncomingMessage);
}

/**
 * Get Response from injector
 * @param injector
 */
export function getResponse(injector: Injector | SyncInjector): RestyResponse {
  return injector.has(Http2ServerResponse) ? injector.get(Http2ServerResponse) : injector.has(FakeServerResponse) ?
    injector.get(FakeServerResponse) : injector.get(ServerResponse);
}

/**
 * @since 9.6.0
 * @function
 * @name getRequestBody
 *
 * @description
 * Read the whole request body as bytes.
 *
 * Three details are not obvious and each one has bitten a caller:
 *
 * 1. **Chunks are coerced.** A real socket emits `Buffer`s, but the fake server emits whatever the
 *    test passed and a middleware may emit strings; `Buffer.concat` throws on anything else.
 * 2. **The result is cached on the request.** The router re-dispatches a thrown request to the
 *    `ERROR` route, so the body of one request can be asked for twice. Without the cache the second
 *    read waits for an `end` event that already fired and the request hangs instead of failing.
 * 3. **The listener is `once`-drained.** A cache hit must not leave a second set of listeners
 *    attached, which would keep the request object reachable.
 *
 * @param request the incoming request
 * @returns the bytes of the body
 */
export function getRequestBody(request: RestyRequest): Promise<Buffer> {
  const cached = (request as any).__typeixBody as Buffer | undefined;
  if (cached !== undefined) {
    return Promise.resolve(cached);
  }
  const pending = (request as any).__typeixBodyPending as Promise<Buffer> | undefined;
  if (pending !== undefined) {
    return pending;
  }
  const read = new Promise<Buffer>((resolve, reject) => {
    let body: Array<Buffer> = [];
    request.on("data", item => body.push(toBuffer(item)));
    request.on("error", reject);
    request.on("end", () => {
      const bytes = Buffer.concat(body);
      (request as any).__typeixBody = bytes;
      resolve(bytes);
    });
  });
  (request as any).__typeixBodyPending = read;
  return read;
}

/**
 * A stream chunk as bytes.
 * @param chunk whatever the stream emitted
 */
function toBuffer(chunk: any): Buffer {
  return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
}


/**
 * @since 7.0.0
 * @decorator
 * @function
 * @name Executor
 * @private
 *
 * @description
 * Responsible for async execution
 *
 */
class Executor {
  private result: any;
  private steps: Array<() => Promise<any>> = [];
  /** runs immediately before the handler, after every interceptor that chose to call it */
  private prepare?: () => Promise<any>;
  private prepared = false;

  constructor(private args: any[], private handlerInjector: Injector, private handler: (...handlerArgs: any[]) => Promise<any>) {
  }

  /**
   * Add a step that runs immediately before the handler.
   *
   * Unlike an interceptor it cannot be skipped: `InterceptedRequest.handler` is {@link Executor.invoke},
   * which calls the final handler directly rather than the next step, so an interceptor that calls
   * `method.handler()` bypasses every interceptor registered after it. A body that must only be read
   * once the gating interceptors have let the request through therefore belongs here.
   *
   * @param prepare the step; a defined return value short-circuits the handler
   */
  setPrepare(prepare: () => Promise<any>) {
    this.prepare = prepare;
  }

  /**
   * Add interceptor
   * @param handler
   */
  addInterceptor(handler: () => Promise<any>) {
    this.steps.push(handler);
  }

  /**
   * Execute steps
   */
  async execute(response: RestyResponse): Promise<any> {
    for (const step of this.steps) {
      let result = await step();
      if (isDefined(result) && !response.writableEnded) {
        return result;
      } else if (isDefined(result) && response.writableEnded) {
        this.result = result;
        break;
      } else if (isUndefined(result) && response.writableEnded) {
        throw new RouterError(
          [
            "On response.end() invoke, interceptor must return value to preserve async behavior!",
            "It's required to return value only if response was ended via node response (ServerResponse | Http2ServerResponse) api!",
            "",
            "Invalid:",
            "async invoke(method: InterceptedRequest): Promise<any> {",
            "\tlet result = await method.handler();",
            "\tmethod.response.end(result);",
            "}",
            "",
            "Valid:",
            "async invoke(method: InterceptedRequest): Promise<any> {",
            "\tlet result = await method.handler();",
            "\tmethod.response.end(result);",
            "\treturn result;",
            "}",
            "",
            "@Inject() service: MyService",
            "async invoke(method: InterceptedRequest): Promise<any> {",
            "\tlet result = await method.handler();",
            "\tthis.service.fire(result);",
            "}",
            "",
            "@Inject() service: MyService",
            "async invoke(method: InterceptedRequest): Promise<any> {",
            "\tlet result = await method.handler();",
            "\treturn this.service.transform(result);",
            "}"
          ].join("\n"),
          500
        );
      }
    }
    return await this.invoke();
  }

  /**
   * Invoke
   */
  async invoke(): Promise<any> {
    if (isUndefined(this.result)) {
      if (this.prepare !== undefined && !this.prepared) {
        this.prepared = true;
        const refusal = await this.prepare();
        /** a step that refused has already written the status, and its value is the response */
        if (isDefined(refusal)) {
          return refusal;
        }
      }
      this.result = await this.handler(...this.args.map(token => this.handlerInjector.get(token)));
    }
    return await this.result;
  }
}

/**
 * Apply server injectables
 * @since 7.0.0
 * @function
 * @param handlerInjector
 * @param route
 * @param config
 * @private
 */
async function applyServerInjectables(
  handlerInjector: Injector | SyncInjector,
  route: IResolvedRoute, config?: ServerConfig
): Promise<Array<IProvider>> {
  let providers: Array<IProvider> = [];
  const request = getRequest(handlerInjector);
  const response = getResponse(handlerInjector);
  /**
   * Expose the request injector itself so a controller can reach request scoped values
   * through the helpers (getRequest / getResponse) instead of hardcoding http1 types.
   * Needed by controllers that must work on http, http2 and the mock server alike.
   */
  if (!handlerInjector.has(Injector)) {
    handlerInjector.set(Injector, handlerInjector);
  }
  if (!handlerInjector.hasName()) {
    const requestName = "Request: " + route.url + ":" + route.method;
    handlerInjector.setName({provide: requestName, useValue: requestName});
  }
  // add route params to injector
  for (const key of Reflect.ownKeys(route.params)) {
    handlerInjector.set(PATH_PARAM + key.toString(), Reflect.get(route.params, key));
  }
  // if its mock server attach correct Request & Response classes
  if (config?.isMockServer) {
    [IncomingMessage, Http2ServerRequest].forEach(item => providers.push({
      provide: item,
      useValue: request
    }));
    [ServerResponse, Http2ServerResponse].forEach(item => providers.push({
      provide: item,
      useValue: response
    }));
    if (isArray(config.mockProviders)) {
      providers = providers.concat(config.mockProviders);
    }
  }
  return providers;
}

/**
 * Apply interceptor
 * @since 7.0.0
 * @function
 * @name applyHandler
 * @param provider
 * @param actionParams
 * @param propertyKey
 * @param handlerInjector
 * @param providers
 * @param controllerProviders
 * @private
 *
 */
async function applyHandler(
  provider: IProvider,
  actionParams: Array<any>,
  propertyKey: string | symbol,
  handlerInjector: Injector | SyncInjector,
  providers: Array<IProvider>,
  controllerProviders: Array<IProvider>
): Promise<any> {
  const instance = await handlerInjector.createAndResolve(
    provider,
    shiftLeft(providers, controllerProviders)
  );
  return await Reflect.get(instance, propertyKey).apply(
    instance,
    actionParams
  );
}

/**
 * Create Route Handler
 * @param routeDefinition
 * @param config
 */
export function createRouteHandler(routeDefinition: RouteDefinition, config?: ServerConfig): IRouteHandler {
  const methodKey = routeDefinition.method.propertyKey as string | symbol;
  const actionParams = getMethodParams(routeDefinition.allControllerMetadata, methodKey);
  const controllerProviders = verifyProviders(routeDefinition.controller.metadata.providers ?? []);
  /**
   * Global interceptors run first, so they wrap everything a controller or method adds.
   * This is the hook a security filter chain uses to cover every route, including the ones
   * registered by extension packages.
   */
  let interceptors: Array<ResolvedInterceptor> = verifyProviders(config?.interceptors ?? [])
    .map(item => ({provider: item, args: {}}));
  verifyProviders(routeDefinition.controller.metadata.interceptors ?? [])
    .forEach(item => interceptors.push({provider: item, args: {}}));
  routeDefinition.allControllerMetadata.filter(item =>
    item.decorator !== undefined && REQUEST_INTERCEPTORS.has(item.decorator) &&
    item.propertyKey === routeDefinition.method.propertyKey
  ).forEach(item => interceptors.push({
    provider: verifyProvider(item.args.Class),
    args: item.args.args
  }));
  /**
   * A `@Body()` parameter is resolved immediately before the handler rather than as an interceptor:
   * `InterceptedRequest.handler` bypasses the remaining steps, so a step could be skipped by any
   * interceptor that calls it. Resolving at invoke time still puts the read after every gating
   * interceptor and before the arguments are mapped.
   */
  const bodyParams = routeDefinition.allControllerMetadata.filter(item =>
    item.decorator === Body && item.propertyKey === routeDefinition.method.propertyKey
  );
  const bodyParamsOfRoute = bodyParams.length === 0 ? undefined : bodyParams.map(item => ({
    token: item.args.token,
    type: getDeclaredParamTypes(
      routeDefinition.allControllerMetadata,
      methodKey
    )[item.paramIndex as number],
    options: item.args.options
  }));
  const queryParams = routeDefinition.allControllerMetadata.filter(item =>
    item.decorator === Query && item.propertyKey === routeDefinition.method.propertyKey
  );
  const queryParamsOfRoute = queryParams.length === 0 ? undefined : queryParams.map(item => ({
    token: item.args.token,
    type: getDeclaredParamTypes(
      routeDefinition.allControllerMetadata,
      methodKey
    )[item.paramIndex as number],
    options: item.args.options
  }));
  const responseSchemaRecord = routeDefinition.allControllerMetadata.find(item =>
    item.decorator === ResponseSchema && item.propertyKey === routeDefinition.method.propertyKey
  );
  return async (handlerInjector: Injector, route: IResolvedRoute) => {
    let providers: Array<IProvider> = await applyServerInjectables(handlerInjector, route, config);
    const request = getRequest(handlerInjector);
    const response = getResponse(handlerInjector);
    const instance = await handlerInjector.createAndResolve(
      routeDefinition.controller.provider,
      shiftLeft(providers, controllerProviders)
    );
    const routeInfo = {
      controller: routeDefinition.controller.provider?.provide?.name,
      handler: String(methodKey),
      method: String(routeDefinition.method.decorator?.name ?? "").toUpperCase(),
      path: route.path
    };
    /**
     * Kept on the resolved route too: the response can finish and destroy the request injector
     * before the router reads route attributes for telemetry.
     */
    (route as any).__typeixRouteInfo = routeInfo;
    if (!handlerInjector.has(ROUTE_INFO)) {
      handlerInjector.set(ROUTE_INFO, routeInfo);
    }
    const executor = new Executor(actionParams, handlerInjector, async (...handlerArgs: any[]) =>
      await Reflect.get(instance, methodKey).apply(
        instance,
        handlerArgs
      )
    );
    if (bodyParamsOfRoute !== undefined || queryParamsOfRoute !== undefined) {
      executor.setPrepare(async () => {
        if (bodyParamsOfRoute !== undefined) {
          const refusal = await resolveBodyParams(handlerInjector, request, response, bodyParamsOfRoute);
          if (isDefined(refusal)) {
            return refusal;
          }
        }
        if (queryParamsOfRoute !== undefined) {
          return await resolveQueryParams(handlerInjector, route, response, queryParamsOfRoute);
        }
        return undefined;
      });
    }
    for (const item of interceptors) {
      executor.addInterceptor(() => {
        const method: InterceptedRequest = {
          handler: () => executor.invoke(),
          route,
          request,
          response,
          injector: handlerInjector,
          args: item.args
        };
        return applyHandler(
          item.provider,
          Array.of(method),
          INTERCEPTOR_METHOD,
          handlerInjector,
          providers,
          controllerProviders
        );
      });
    }
    const result = await executor.execute(response);
    if (
      responseSchemaRecord !== undefined &&
      responseSchemaRecord.args?.enabled !== false &&
      isDefined(result) &&
      !Buffer.isBuffer(result) &&
      !isWebResponse(result) &&
      !isWebReadableStream(result) &&
      !response.writableEnded
    ) {
      try {
        return await validateStandardSchema(responseSchemaRecord.args.schema, result, "Response", 500);
      } catch (error) {
        const status = error instanceof RouterError ? error.getCode() : 500;
        const message = error instanceof RouterError ?
          error.getMessage() :
          (error instanceof Error ? error.message : String(error));
        response.statusCode = status;
        const refusal: any = {message, statusCode: status};
        if (Array.isArray((error as any)?.issues)) {
          refusal.issues = (error as any).issues;
        }
        return refusal;
      }
    }
    return result;
  };
}

/**
 * @since 7.0.0
 * @function
 * @name createRoute
 * @param {RouteMethodDefinition} method
 * @param {Function | IProvider} controller
 * @param {Function | IProvider} module
 * @param {ServerConfig} config
 */
export function createRoute(
  method: RouteMethodDefinition,
  controller: Function | IProvider,
  module?: Function | IProvider,
  config?: ServerConfig): IRouteHandler {
  return createRouteHandler(createRouteDefinition(method, controller, module), config);
}
