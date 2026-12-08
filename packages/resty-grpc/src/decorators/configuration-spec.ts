import {DEFAULT_LOADER_OPTIONS} from "../helpers/proto";
import {GrpcConfig, GrpcConfiguration, grpcConfigurationOf, mergeGrpcConfiguration} from "./configuration";

describe("@GrpcConfiguration declaration", () => {

  it("should publish the configuration", () => {
    @GrpcConfiguration({protoPath: ["proto/*.proto"], health: true})
    class Application {
    }
    expect(grpcConfigurationOf(Application)?.health).toBe(true);
  });

  it("should answer undefined without the decorator", () => {
    class Bare {
    }
    expect(grpcConfigurationOf(Bare)).toBeUndefined();
  });

  it("should copy the object", () => {
    const config: GrpcConfig = {protoPath: ["a.proto"]};
    @GrpcConfiguration(config)
    class Target {
    }
    config.protoPath = ["b.proto"];
    expect(grpcConfigurationOf(Target)?.protoPath).toEqual(["a.proto"]);
  });
});

describe("@GrpcConfiguration validation", () => {

  it("should require protoPath", () => {
    expect(() => GrpcConfiguration({} as any)).toThrow(/protoPath is required/);
    expect(() => GrpcConfiguration({protoPath: []})).toThrow(/protoPath is required/);
    expect(() => GrpcConfiguration({protoPath: ""})).toThrow(/protoPath is required/);
    expect(() => GrpcConfiguration({protoPath: [""]})).toThrow(/protoPath is required/);
  });

  it("should accept a single glob", () => {
    expect(() => GrpcConfiguration({protoPath: "proto/*.proto"})).not.toThrow();
  });

  it("should reject a non positive limit", () => {
    expect(() => GrpcConfiguration({protoPath: "a.proto", maxReceiveMessageLength: 0}))
      .toThrow(/maxReceiveMessageLength must be a positive integer, received 0/);
    expect(() => GrpcConfiguration({protoPath: "a.proto", maxSendMessageLength: -1}))
      .toThrow(/maxSendMessageLength must be a positive integer/);
    expect(() => GrpcConfiguration({protoPath: "a.proto", maxConcurrentCallsPerConnection: 1.5}))
      .toThrow(/maxConcurrentCallsPerConnection must be a positive integer/);
  });

  it("should reject an unknown masking mode", () => {
    expect(() => GrpcConfiguration({protoPath: "a.proto", errorMasking: "everything" as any}))
      .toThrow(/errorMasking must be "status", "message" or "full"/);
  });

  it("should reject an unknown credentials mode", () => {
    expect(() => GrpcConfiguration({protoPath: "a.proto", credentials: {mode: "plain"} as any}))
      .toThrow(/credentials.mode must be "insecure" or "tls"/);
  });

  it("should require key and cert for tls", () => {
    expect(() => GrpcConfiguration({protoPath: "a.proto", credentials: {mode: "tls"} as any}))
      .toThrow(/credentials mode "tls" needs key and cert/);
    expect(() => GrpcConfiguration({protoPath: "a.proto", credentials: {mode: "tls", key: "k", cert: "c"}}))
      .not.toThrow();
  });

  it("should accept insecure", () => {
    expect(() => GrpcConfiguration({protoPath: "a.proto", credentials: {mode: "insecure"}})).not.toThrow();
  });

  it("should reject a non object", () => {
    expect(() => GrpcConfiguration(null as any)).toThrow(/configuration must be an object/);
  });
});

describe("mergeGrpcConfiguration", () => {

  it("should answer an empty object when neither is given", () => {
    expect(mergeGrpcConfiguration(undefined, undefined)).toEqual({});
  });

  it("should return the declared configuration with loader defaults applied", () => {
    const merged = mergeGrpcConfiguration({protoPath: ["a.proto"]}, undefined);
    expect(merged.protoPath).toEqual(["a.proto"]);
    expect(merged.loader).toEqual(DEFAULT_LOADER_OPTIONS);
  });

  it("should let the explicit configuration win per key", () => {
    const merged = mergeGrpcConfiguration({protoPath: ["a.proto"], health: false}, {health: true});
    expect(merged.health).toBe(true);
    expect(merged.protoPath).toEqual(["a.proto"]);
  });

  it("should merge loader options over both the defaults and the declared values", () => {
    const merged = mergeGrpcConfiguration(
      {protoPath: ["a.proto"], loader: {keepCase: true, longs: String}},
      {loader: {keepCase: false}}
    );
    expect(merged.loader).toMatchObject({keepCase: false, longs: String, defaults: true});
  });

  it("should replace credentials whole", () => {
    /** a key from one and a cert from the other is never what anyone means */
    const merged = mergeGrpcConfiguration(
      {protoPath: ["a.proto"], credentials: {mode: "tls", key: "declared-key", cert: "declared-cert"}},
      {credentials: {mode: "insecure"}}
    );
    expect(merged.credentials).toEqual({mode: "insecure"});
  });

  it("should keep a declared credential when the override has none", () => {
    const merged = mergeGrpcConfiguration({protoPath: ["a.proto"], credentials: {mode: "insecure"}}, {health: true});
    expect(merged.credentials).toEqual({mode: "insecure"});
  });
});
