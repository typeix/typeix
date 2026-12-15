import {Injector, IProvider, verifyProvider, verifyProviders} from "@typeix/resty";
import {IModuleMetadata as TypeixModuleMetadata} from "@typeix/modules";
import {IMetadata} from "@typeix/metadata";
import {GRPC_CONTROLLER} from "../decorators/controller";
import {BidiStream, ClientStream, GrpcMethodMetadata, ServerStream, Unary} from "../decorators/methods";
import {GrpcDefinition, GrpcDiscovery, GrpcHandler, GrpcRpcShape, shapeOf} from "../interfaces";
import {GrpcMethodDescriptor, GrpcServiceDescriptor, describeMethods} from "./proto";

/**
 * Module metadata as this package reads it: the controllers a module declares.
 */
interface ModuleMetadata extends TypeixModuleMetadata {
  controllers?: Array<IProvider | Function>;
}

/**
 * Handler decorators, in the order their metadata is read.
 *
 * Identity comparison against the decorator function is what `createMethodDecorator` stores, so it
 * is also what discovery can rely on.
 */
const SHAPE_DECORATORS: Array<{decorator: Function; shape: GrpcRpcShape}> = [
  {decorator: Unary, shape: "unary"},
  {decorator: ServerStream, shape: "server-stream"},
  {decorator: ClientStream, shape: "client-stream"},
  {decorator: BidiStream, shape: "bidi"}
];

/**
 * @since 9.5.0
 * @function
 * @name getGrpcDefinitions
 *
 * @description
 * Collect every `@GrpcController` from the module graph.
 *
 * Same walk as the other transports: iterate module metadata, keep controllers carrying the
 * decorator. Nothing is validated here — {@link validateDefinitions} does that against the proto,
 * so a controller can be discovered and then rejected with a message that names the rpc.
 *
 * @param moduleInjector the injector `pipeServer` or `createModuleInjector` produced
 */
export function getGrpcDefinitions(moduleInjector: any): GrpcDiscovery {
  const definitions: Array<GrpcDefinition> = [];
  moduleInjector.getAllMetadata().forEach((moduleMetadata: ModuleMetadata, module: Function) => {
    verifyProviders(moduleMetadata.controllers ?? [])
      .filter((provider: IProvider) => grpcControllerOfProvider(provider) !== undefined)
      .forEach((provider: IProvider) => {
        const options = grpcControllerOfProvider(provider);
        const allMetadata = Injector.Sync.getAllMetadataForTarget(provider);
        definitions.push({
          provider,
          module: verifyProvider(module),
          service: options.service,
          providers: options.providers ?? [],
          interceptors: options.interceptors ?? [],
          allMetadata,
          handlers: handlersOf(allMetadata),
          /** kept so validation can bind an undecorated method when inference is on */
          prototype: targetOf(provider)
        });
      });
  });
  return {definitions};
}

/**
 * The class a provider describes, for the prototype its methods live on.
 * @param provider the provider
 */
function targetOf(provider: IProvider): any {
  return (provider as any).useClass ?? provider.provide;
}

/**
 * Read the controller metadata of a provider.
 * @param provider the provider
 */
function grpcControllerOfProvider(provider: IProvider): {service: string; providers?: Array<any>; interceptors?: Array<any>} {
  const target = (provider as any).useClass ?? provider.provide;
  return Reflect.getMetadata(GRPC_CONTROLLER, target);
}

/**
 * Collect the rpc handlers of one controller.
 * @param allMetadata every metadata record of the class
 */
function handlersOf(allMetadata: Array<IMetadata>): Array<GrpcHandler> {
  const handlers: Array<GrpcHandler> = [];
  for (const record of allMetadata) {
    const shape = SHAPE_DECORATORS.find(item => item.decorator === record.decorator);
    if (shape === undefined || record.type !== "method") {
      continue;
    }
    const metadata = (record.args ?? {}) as GrpcMethodMetadata;
    handlers.push({
      metadata: record,
      propertyKey: record.propertyKey as string | symbol,
      shape: metadata.shape ?? shape.shape,
      rpcName: metadata.rpcName
    });
  }
  return handlers;
}

/**
 * @since 9.5.0
 * @function
 * @name validateDefinitions
 *
 * @description
 * Check every controller against the loaded proto.
 *
 * Runs **before the port opens**, so a mismatch is a startup failure with the fix in the message
 * rather than a runtime `UNIMPLEMENTED` a client has to discover.
 *
 * The rpc is resolved by, in order: the decorator's explicit name, the handler name, and a
 * case-insensitive match — so `sayHello` finds `SayHello`, and a `keepCase` proto's `say_hello`
 * too.
 *
 * @param definitions controllers from {@link getGrpcDefinitions}
 * @param services the proto index
 * @param config effective configuration, for `partialServices`
 * @throws Error naming the controller, the rpc and what is available
 */
export function validateDefinitions(
  definitions: Array<GrpcDefinition>,
  services: Map<string, GrpcServiceDescriptor>,
  config: {partialServices?: boolean; inferMethods?: boolean} = {}
): void {
  const owners = new Map<string, string>();
  for (const definition of definitions) {
    const name = (definition.provider.provide as any)?.name ?? String(definition.provider.provide);
    const owner = owners.get(definition.service);
    if (owner !== undefined) {
      throw new Error(`service "${definition.service}" is claimed by ${owner} and ${name}`);
    }
    owners.set(definition.service, name);

    const descriptor = services.get(definition.service);
    if (descriptor === undefined) {
      const available = [...services.keys()].join(", ") || "none";
      throw new Error(
        `@GrpcController: service "${definition.service}" is not in the loaded protos; available: ${available}`
      );
    }
    const covered = new Set<string>();
    for (const handler of definition.handlers) {
      const rpc = resolveRpc(descriptor, handler);
      if (rpc === undefined) {
        throw new Error(
          `@${decoratorName(handler.shape)}() ${String(handler.propertyKey)} on ${definition.service}: ` +
          `no rpc "${handler.rpcName ?? String(handler.propertyKey)}"; available: ${describeMethods(descriptor)}`
        );
      }
      const declared = shapeOf(rpc.requestStream, rpc.responseStream);
      if (declared !== handler.shape) {
        throw new Error(
          `@${decoratorName(handler.shape)}() ${String(handler.propertyKey)}: rpc ${rpc.name} is ${declared}, ` +
          `handler declared ${handler.shape}`
        );
      }
      /** the key the implementation object is looked up by, not the camelCase alias */
      handler.rpc = rpc.name;
      covered.add(rpc.originalName);
    }
    if (config.inferMethods === true) {
      inferHandlers(definition, descriptor, covered);
    }
    if (config.partialServices !== true) {
      const missing = [...descriptor.methods.values()].filter(item => !covered.has(item.originalName));
      if (missing.length > 0) {
        throw new Error(
          `${definition.service}.${missing.map(item => item.name).join(", ")} has no handler; ` +
          "implement it, or set partialServices: true"
        );
      }
    }
  }
}

/**
 * @since 9.5.0
 * @function
 * @name inferHandlers
 *
 * @description
 * Bind an rpc whose handler carries no shape decorator.
 *
 * `inferMethods: true` is for a proto with many rpcs, where annotating every method is noise: the
 * descriptor already says which rpcs are streaming, so the shape needs no declaration. The rule is
 * deliberately narrow — the method must already exist on the controller under a name that matches
 * the rpc, so inference can only *bind* a method, never invent one.
 *
 * A decorated handler still wins, so mixing both styles in one controller works.
 *
 * @param definition the controller
 * @param descriptor the service
 * @param covered rpc names already bound, updated in place
 * @throws Error when the inferred shape and the method signature cannot be reconciled
 */
function inferHandlers(
  definition: GrpcDefinition,
  descriptor: GrpcServiceDescriptor,
  covered: Set<string>
): void {
  const prototype = definition.prototype?.prototype ?? {};
  for (const rpc of descriptor.methods.values()) {
    if (covered.has(rpc.originalName)) {
      continue;
    }
    const propertyKey = findMethodKey(prototype, rpc);
    if (propertyKey === undefined) {
      continue;
    }
    definition.handlers.push({
      metadata: {decorator: undefined, type: "method", propertyKey} as unknown as IMetadata,
      propertyKey,
      shape: shapeOf(rpc.requestStream, rpc.responseStream),
      rpc: rpc.name,
      inferred: true
    });
    covered.add(rpc.originalName);
  }
}

/**
 * The method on the prototype that implements an rpc, matched the same way a decorated handler is.
 * @param prototype the controller prototype
 * @param rpc the rpc
 */
function findMethodKey(prototype: any, rpc: GrpcMethodDescriptor): string | undefined {
  const wanted = normalise(rpc.name);
  return Object.getOwnPropertyNames(prototype).find(key =>
    key !== "constructor" && normalise(key) === wanted && typeof prototype[key] === "function"
  );
}

/**
 * Resolve the rpc a handler implements.
 * @param descriptor the service
 * @param handler the handler
 */
function resolveRpc(descriptor: GrpcServiceDescriptor, handler: GrpcHandler): GrpcMethodDescriptor | undefined {
  const wanted = handler.rpcName ?? String(handler.propertyKey);
  const exact = [...descriptor.methods.values()].find(item =>
    item.name === wanted || item.originalName === wanted
  );
  if (exact !== undefined) {
    return exact;
  }
  /**
   * Normalised match, so a handler named in snake_case finds a PascalCase rpc: `say_hello` and
   * `SayHello` both reduce to `sayhello`. That is what lets one controller body work against a
   * `keepCase` proto and a generated-interface one without renaming methods.
   */
  const normalised = normalise(wanted);
  return [...descriptor.methods.values()].find(item =>
    normalise(item.name) === normalised || normalise(item.originalName) === normalised
  );
}

/**
 * Reduce a name to its comparable form: lower case, separators removed.
 * @param value rpc or handler name
 */
function normalise(value: string): string {
  return value.replace(/[_-]/g, "").toLowerCase();
}

/**
 * The decorator name of a shape, for an error message.
 * @param shape the shape
 */
function decoratorName(shape: GrpcRpcShape): string {
  return SHAPE_DECORATORS.find(item => item.shape === shape)?.decorator.name ?? shape;
}
