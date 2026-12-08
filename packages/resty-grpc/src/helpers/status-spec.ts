import {status} from "@grpc/grpc-js";
import {cancellationStatus, GrpcError, toStatus} from "./status";

describe("toStatus", () => {

  it("should pass a GrpcError through unchanged", () => {
    const details = [{type: "text/plain", value: Buffer.from("more")}];
    expect(toStatus(new GrpcError(status.NOT_FOUND, "missing", details))).toEqual({
      code: status.NOT_FOUND,
      message: "missing",
      details
    });
  });

  it("should mask the message by default", () => {
    /** an internal hostname must not reach a caller */
    expect(toStatus(new Error("refused 10.0.0.4"))).toEqual({code: status.UNKNOWN, message: "Internal error"});
  });

  it("should keep the message with the message mode", () => {
    expect(toStatus(new Error("boom"), "message")).toEqual({code: status.UNKNOWN, message: "boom"});
  });

  it("should keep the message and the stack with the full mode", () => {
    const result = toStatus(new Error("boom"), "full");
    expect(result.code).toBe(status.UNKNOWN);
    expect(result.message).toBe("boom");
    expect(result.details?.[0].value.toString("utf8")).toContain("Error: boom");
  });

  it("should handle a thrown value that is not an Error", () => {
    expect(toStatus("a string", "message")).toEqual({code: status.UNKNOWN, message: "a string"});
    expect(toStatus(42, "status")).toEqual({code: status.UNKNOWN, message: "Internal error"});
  });

  it("should not add details in full mode for a value without a stack", () => {
    expect(toStatus({message: "plain"}, "full").details).toBeUndefined();
  });
});

describe("cancellationStatus", () => {

  it("should report CANCELLED rather than UNKNOWN", () => {
    expect(cancellationStatus()).toEqual({code: status.CANCELLED, message: "Cancelled by the client"});
  });
});
