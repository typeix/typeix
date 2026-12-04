import {GraphQLError} from "graphql";
import {errorOptionsOf, formatError, formatErrors, isExecutionError} from "./errors";

function executionError(message: string, extensions?: Record<string, any>): GraphQLError {
  return new GraphQLError(message, {
    path: ["books", 0, "author"],
    originalError: new Error(message),
    extensions: extensions ?? {code: "INTERNAL"}
  });
}

function validationError(message: string): GraphQLError {
  return new GraphQLError(message);
}

describe("error formatting", () => {

  it("should classify execution errors by path or originalError", () => {
    expect(isExecutionError(executionError("x"))).toBe(true);
    expect(isExecutionError(new GraphQLError("x", {path: ["a"]}))).toBe(true);
    expect(isExecutionError(new GraphQLError("x", {originalError: new TypeError("t")}))).toBe(true);
    expect(isExecutionError(validationError("x"))).toBe(false);
  });

  it("should keep the message when masking is off", () => {
    const formatted = formatError(executionError("secret db detail"));
    expect(formatted.message).toBe("secret db detail");
    expect(formatted.extensions).toEqual({code: "INTERNAL"});
  });

  it("should mask a resolver error", () => {
    const formatted = formatError(executionError("secret db detail"), {maskErrors: true});
    expect(formatted.message).toBe("Internal server error");
    expect(formatted.path).toEqual(["books", 0, "author"]);
  });

  it("should drop extensions on a masked error", () => {
    const formatted = formatError(executionError("x", {code: "P2025", detail: "table users"}), {maskErrors: true});
    expect(formatted.extensions).toBeUndefined();
  });

  it("should keep extensions on a masked error when asked", () => {
    const formatted = formatError(
      executionError("x", {code: "P2025"}),
      {maskErrors: true, includeExtensions: true}
    );
    expect(formatted.extensions).toEqual({code: "P2025"});
  });

  it("should use a custom masked message", () => {
    const formatted = formatError(executionError("x"), {maskErrors: true, maskedMessage: "Something failed"});
    expect(formatted.message).toBe("Something failed");
  });

  it("should never mask a validation error", () => {
    const formatted = formatError(validationError("Cannot query field \"nope\""), {maskErrors: true});
    expect(formatted.message).toBe("Cannot query field \"nope\"");
  });

  it("should report the real error to onError before masking", () => {
    const seen: Array<{message: string; masked: boolean}> = [];
    formatError(executionError("secret"), {
      maskErrors: true,
      onError: (error, info) => seen.push({message: error.message, masked: info.masked})
    });
    expect(seen).toEqual([{message: "secret", masked: true}]);
  });

  it("should report validation errors to onError as unmasked", () => {
    const seen: Array<{message: string; masked: boolean}> = [];
    formatError(validationError("bad"), {maskErrors: true, onError: (error, info) => seen.push({
      message: error.message, masked: info.masked
    })});
    expect(seen).toEqual([{message: "bad", masked: false}]);
  });

  it("should wrap a plain error", () => {
    expect(formatError(new Error("x"))).toEqual({message: "x"});
    expect(formatError("x")).toEqual({message: "x"});
    expect(formatError(undefined)).toEqual({message: "undefined"});
  });

  it("should format a list", () => {
    const formatted = formatErrors([executionError("a"), validationError("b")], {maskErrors: true});
    expect(formatted.map(item => item.message)).toEqual(["Internal server error", "b"]);
  });

  it("should pick options out of a config", () => {
    const onError = () => undefined;
    expect(errorOptionsOf({
      maskErrors: true,
      maskedMessage: "m",
      includeExtensions: true,
      onError
    })).toEqual({maskErrors: true, maskedMessage: "m", includeExtensions: true, onError});
  });
});
