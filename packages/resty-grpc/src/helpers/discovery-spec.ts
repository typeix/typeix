import {join} from "path";
import {IProvider, verifyProvider} from "@typeix/di";
import {RootModule} from "@typeix/resty";
import {GrpcController} from "../decorators/controller";
import {BidiStream, ClientStream, ServerStream, Unary} from "../decorators/methods";
import {GrpcDefinition, GrpcRpcShape, shapeOf} from "../interfaces";
import {getGrpcDefinitions, validateDefinitions} from "./discovery";
import {indexServices, loadProtos} from "./proto";

const FIXTURES = join(__dirname, "fixtures");
const {services} = loadProtos(["hello.proto", "vault.proto"], {}, FIXTURES);

/**
 * Build the definition list a controller declaration would produce, without a module graph.
 *
 * Discovery is exercised separately; these cases are about validation, so the definition is
 * constructed directly and the proto stays the only variable.
 */
function definitionOf(
  service: string,
  handlers: Array<{propertyKey: string; shape: GrpcRpcShape; rpcName?: string}>,
  name = "TestController"
): GrpcDefinition {
  const target = {[name]: class {}}[name];
  return {
    provider: verifyProvider(target) as IProvider,
    module: verifyProvider(class Module {}),
    service,
    providers: [],
    interceptors: [],
    allMetadata: [],
    handlers: handlers.map(handler => ({
      metadata: {decorator: Unary, type: "method", propertyKey: handler.propertyKey} as any,
      propertyKey: handler.propertyKey,
      shape: handler.shape,
      rpcName: handler.rpcName
    }))
  };
}

describe("shapeOf", () => {

  it("should derive the shape from the stream pair", () => {
    expect(shapeOf(false, false)).toBe("unary");
    expect(shapeOf(false, true)).toBe("server-stream");
    expect(shapeOf(true, false)).toBe("client-stream");
    expect(shapeOf(true, true)).toBe("bidi");
  });
});

describe("validateDefinitions", () => {

  it("should accept a unary handler", () => {
    expect(() => validateDefinitions([
      definitionOf("hello.HelloService", [
        {propertyKey: "sayHello", shape: "unary"},
        {propertyKey: "whoami", shape: "unary"}
      ])
    ], services)).not.toThrow();
  });

  it("should accept a handler name that only matches case-insensitively", () => {
    /** `say_hello` and `sayHello` both find `SayHello` */
    expect(() => validateDefinitions([definitionOf("hello.HelloService", [{propertyKey: "SayHello", shape: "unary"}])], services, {partialServices: true}))
      .not.toThrow();
    expect(() => validateDefinitions([definitionOf("hello.HelloService", [{propertyKey: "say_hello", shape: "unary"}])], services, {partialServices: true}))
      .not.toThrow();
  });

  it("should accept an explicit rpc name that differs from the handler", () => {
    expect(() => validateDefinitions([
      definitionOf("hello.HelloService", [{propertyKey: "greet", shape: "unary", rpcName: "SayHello"}])
    ], services, {partialServices: true})).not.toThrow();
  });

  it("should accept all four shapes against the vault service", () => {
    expect(() => validateDefinitions([
      definitionOf("vault.VaultService", [
        {propertyKey: "stats", shape: "unary"},
        {propertyKey: "upload", shape: "client-stream"},
        {propertyKey: "download", shape: "server-stream"},
        {propertyKey: "failing", shape: "server-stream"},
        {propertyKey: "sync", shape: "bidi"}
      ])
    ], services)).not.toThrow();
  });

  it("should record the rpc each handler resolved to", () => {
    const definition = definitionOf("hello.HelloService", [{propertyKey: "sayHello", shape: "unary"}]);
    validateDefinitions([definition], services, {partialServices: true});
    expect(definition.handlers[0].rpc).toBe("SayHello");
  });

  it("should refuse a service that is not in the protos", () => {
    expect(() => validateDefinitions([definitionOf("hello.Greeter", [{propertyKey: "sayHello", shape: "unary"}])], services))
      .toThrow(/@GrpcController: service "hello.Greeter" is not in the loaded protos; available: hello.HelloService, vault.VaultService/);
  });

  it("should refuse an rpc that does not exist, listing what does", () => {
    expect(() => validateDefinitions([definitionOf("hello.HelloService", [{propertyKey: "sayHi", shape: "unary"}])], services))
      .toThrow(/@Unary\(\) sayHi on hello.HelloService: no rpc "sayHi"; available: SayHello, Whoami/);
  });

  it("should refuse a shape that disagrees with the proto", () => {
    expect(() => validateDefinitions([definitionOf("hello.HelloService", [{propertyKey: "sayHello", shape: "server-stream"}])], services))
      .toThrow(/@ServerStream\(\) sayHello: rpc SayHello is unary, handler declared server-stream/);
  });

  it("should name the decorator of the declared shape in the error", () => {
    expect(() => validateDefinitions([definitionOf("vault.VaultService", [
      {propertyKey: "stats", shape: "unary"},
      {propertyKey: "upload", shape: "server-stream"},
      {propertyKey: "download", shape: "server-stream"},
      {propertyKey: "sync", shape: "bidi"}
    ])], services, {partialServices: true})).toThrow(/@ServerStream\(\) upload: rpc Upload is client-stream/);
  });

  it("should refuse two controllers claiming one service", () => {
    expect(() => validateDefinitions([
      definitionOf("hello.HelloService", [{propertyKey: "sayHello", shape: "unary"}], "FirstController"),
      definitionOf("hello.HelloService", [{propertyKey: "sayHello", shape: "unary"}], "SecondController")
    ], services, {partialServices: true})).toThrow(/service "hello.HelloService" is claimed by FirstController and SecondController/);
  });

  it("should refuse a service whose rpcs are not all implemented", () => {
    expect(() => validateDefinitions([
      definitionOf("vault.VaultService", [{propertyKey: "stats", shape: "unary"}])
    ], services)).toThrow(/vault.VaultService.Upload, Download, Sync, Failing has no handler; implement it, or set partialServices: true/);
  });

  it("should allow it when partialServices is set", () => {
    expect(() => validateDefinitions([
      definitionOf("vault.VaultService", [{propertyKey: "stats", shape: "unary"}])
    ], services, {partialServices: true})).not.toThrow();
  });

  it("should refuse everything when the proto index is empty", () => {
    expect(() => validateDefinitions([definitionOf("hello.HelloService", [{propertyKey: "sayHello", shape: "unary"}])], new Map()))
      .toThrow(/available: none/);
  });

  it("should validate an empty definition list", () => {
    expect(() => validateDefinitions([], services)).not.toThrow();
  });
});

describe("getGrpcDefinitions", () => {
  it("should be exercised through a real module graph", () => {
    /**
     * The module walk is covered by the integration spec, which builds the application the way a
     * user does. This case guards the index export so the function is reachable from the barrel.
     */
    expect(typeof getGrpcDefinitions).toBe("function");
    expect(typeof indexServices).toBe("function");
    expect(typeof RootModule).toBe("function");
    expect(typeof GrpcController).toBe("function");
    expect(typeof ClientStream).toBe("function");
    expect(typeof BidiStream).toBe("function");
  });
});
