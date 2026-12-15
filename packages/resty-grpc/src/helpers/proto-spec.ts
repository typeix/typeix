import {join} from "path";
import {
  DEFAULT_LOADER_OPTIONS,
  GrpcProtoError,
  describeMethods,
  indexServices,
  loadProtos,
  resolveProtoFiles
} from "./proto";

const FIXTURES = join(__dirname, "fixtures");

describe("resolveProtoFiles", () => {

  it("should expand a glob", () => {
    const files = resolveProtoFiles("*.proto", FIXTURES);
    expect(files).toHaveLength(2);
    expect(files.every(item => item.endsWith(".proto"))).toBe(true);
  });

  it("should accept a list of globs", () => {
    const files = resolveProtoFiles(["hello.proto", "vault.proto"], FIXTURES);
    expect(files).toHaveLength(2);
  });

  it("should be deterministic", () => {
    expect(resolveProtoFiles("*.proto", FIXTURES)).toEqual(resolveProtoFiles("*.proto", FIXTURES));
  });

  it("should refuse a glob that matches nothing", () => {
    expect(() => resolveProtoFiles("nope/*.proto", FIXTURES))
      .toThrow(/@GrpcConfiguration: protoPath matched no files: \["nope\/\*\.proto"\]/);
  });

  it("should report the pattern, not the resolved path", () => {
    try {
      resolveProtoFiles(["missing.proto"], FIXTURES);
      throw new Error("expected a proto error");
    } catch (error) {
      expect(error).toBeInstanceOf(GrpcProtoError);
      expect((error as GrpcProtoError).message).toContain("missing.proto");
    }
  });
});

describe("loadProtos", () => {

  it("should index a unary service", () => {
    const {services, files} = loadProtos("hello.proto", {}, FIXTURES);
    expect(files).toHaveLength(1);
    const service = services.get("hello.HelloService")!;
    expect(service).toBeDefined();
    expect(describeMethods(service)).toBe("SayHello, Whoami");
    const sayHello = service.methods.get("sayHello") ?? [...service.methods.values()][0];
    expect(sayHello.requestStream).toBe(false);
    expect(sayHello.responseStream).toBe(false);
    expect(sayHello.name).toBe("SayHello");
  });

  it("should index all four rpc shapes", () => {
    const {services} = loadProtos("vault.proto", {}, FIXTURES);
    const vault = services.get("vault.VaultService")!;
    const byName = new Map([...vault.methods.values()].map(item => [item.name, item]));
    expect(byName.get("Stats")).toMatchObject({requestStream: false, responseStream: false});
    expect(byName.get("Upload")).toMatchObject({requestStream: true, responseStream: false});
    expect(byName.get("Download")).toMatchObject({requestStream: false, responseStream: true});
    expect(byName.get("Sync")).toMatchObject({requestStream: true, responseStream: true});
  });

  it("should skip message types in the index", () => {
    /** proto-loader puts message types in the same map; only services carry a `service` property */
    const {services} = loadProtos("hello.proto", {}, FIXTURES);
    expect([...services.keys()]).toEqual(["hello.HelloService"]);
  });

  it("should apply the documented loader defaults", () => {
    const {definition} = loadProtos("hello.proto", {}, FIXTURES);
    const message = definition["hello.HelloRequest"] as any;
    const roundTrip = message.deserialize(message.serialize({name: "ada"}));
    /** `defaults: true` is what proto3 semantics need; the value survives the round trip */
    expect(roundTrip.name).toBe("ada");
    expect(DEFAULT_LOADER_OPTIONS).toMatchObject({
      keepCase: true,
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true
    });
  });

  it("should let an option override the default", () => {
    const {definition} = loadProtos("hello.proto", {keepCase: false}, FIXTURES);
    expect(definition["hello.HelloService"]).toBeDefined();
  });

  it("should wrap a loader failure", () => {
    expect(() => loadProtos("fixtures/missing.proto", {}, join(FIXTURES, "..")))
      .toThrow(/protoPath matched no files|proto files could not be loaded/);
  });
});

describe("indexServices", () => {

  it("should build an empty index for a definition with no service", () => {
    expect([...indexServices({}).keys()]).toEqual([]);
  });
});
