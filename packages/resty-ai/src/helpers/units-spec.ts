import {RouterError} from "@typeix/router";
import {aiSdk, loadPackage} from "./sdk";
import {getAIRoutePath, normalizePath} from "../server/path";
import {messageOf, reportError, statusOf} from "../server/errors";
import {chunkStream, isStreamResult, pipeStream} from "../server/stream";

describe("loadPackage", () => {

  it("should load the sdk", () => {
    expect(typeof aiSdk().streamText).toBe("function");
    expect(typeof aiSdk().createProviderRegistry).toBe("function");
  });

  it("should name the package and the install hint when one is missing", () => {
    expect(() => loadPackage("typeix-resty-ai-no-such-package", "install it with: npm install x"))
      .toThrow(/requires the package "typeix-resty-ai-no-such-package", install it with: npm install x/);
  });
});

describe("paths", () => {

  it("should normalise a mount path", () => {
    expect(normalizePath(undefined)).toBe("/");
    expect(normalizePath("")).toBe("/");
    expect(normalizePath("ai")).toBe("/ai");
    expect(normalizePath("/ai/")).toBe("/ai");
    expect(normalizePath("/ai", "/fallback")).toBe("/ai");
  });

  it("should compose the path of a route", () => {
    expect(getAIRoutePath(undefined, "/ai", "chat")).toBe("/ai/chat");
    expect(getAIRoutePath("/v1", "/ai", "chat")).toBe("/v1/ai/chat");
    expect(getAIRoutePath("/", "/", "chat")).toBe("/chat");
    expect(getAIRoutePath(undefined, undefined, undefined)).toBe("/");
  });
});

describe("errors", () => {

  it("should keep the status and the message of a framework error", () => {
    const report = reportError(new RouterError("no route", 404), {route: "POST /x"});
    expect(report.status).toBe(404);
    expect(report.message).toBe("no route");
    expect(report.correlationId).toHaveLength(8);
  });

  it("should keep a status the thrown value carries", () => {
    expect(statusOf(Object.assign(new Error("gone"), {statusCode: 410}))).toBe(410);
    expect(statusOf(new Error("boom"))).toBe(500);
    expect(statusOf("a string")).toBe(500);
  });

  it("should mask anything that is not a framework error", () => {
    const report = reportError(new Error("provider secret"), {masking: true, maskedMessage: "nope"});
    expect(report.status).toBe(500);
    expect(report.message).toBe("nope");
  });

  it("should mask with a default message and log the real one", () => {
    const logged: Array<string> = [];
    const report = reportError(new Error("provider secret"), {
      masking: true,
      route: "POST /ai/chat",
      logger: {error: (message: string): void => {
        logged.push(message); 
      }}
    });
    expect(report.message).toBe("The request could not be completed.");
    expect(logged[0]).toContain("provider secret");
    expect(logged[0]).toContain(report.correlationId);
  });

  it("should not mask a framework error", () => {
    const report = reportError(new RouterError("bad payload", 400), {masking: true});
    expect(report.message).toBe("bad payload");
  });

  it("should describe a thrown value", () => {
    expect(messageOf(new Error("x"))).toBe("x");
    expect(messageOf("plain")).toBe("plain");
  });
});

describe("stream detection", () => {

  it("should recognise a stream result and a chunk iterable", () => {
    expect(isStreamResult(null)).toBe(false);
    expect(isStreamResult("text")).toBe(false);
    expect(isStreamResult({text: "x"})).toBe(false);
    expect(isStreamResult({toUIMessageStream: (): any => null})).toBe(true);
    expect(isStreamResult({[Symbol.asyncIterator]: () => ({next: (): any => ({})})})).toBe(true);
  });
});

describe("pipeStream", () => {

  function sdkSpy(): {calls: Array<any>; sdk: any} {
    const calls: Array<any> = [];
    return {
      calls,
      sdk: {
        pipeUIMessageStreamToResponse: async (options: any): Promise<void> => {
          calls.push(options);
        },
        pipeTextStreamToResponse: async (options: any): Promise<void> => {
          calls.push(options);
        }
      }
    };
  }

  it("should write the UI message stream", async () => {
    const {calls, sdk} = sdkSpy();
    const stream = {type: "ui"};
    await pipeStream(sdk, {toUIMessageStream: (): any => stream, textStream: "text"}, {}, {mode: "ui"});
    expect(calls[0].stream).toBe(stream);
  });

  it("should write the raw text stream", async () => {
    const {calls, sdk} = sdkSpy();
    await pipeStream(sdk, {toUIMessageStream: (): any => null, textStream: "text"}, {}, {mode: "text"});
    expect(calls[0].stream).toBe("text");
  });

  it("should hand the masking decision to the stream", async () => {
    const {sdk} = sdkSpy();
    let report: ((error: unknown) => string) | undefined;
    await pipeStream(sdk, {
      toUIMessageStream: (options: any): any => {
        report = options.onError;
        return null;
      }
    }, {}, {mode: "ui", masking: true, maskedMessage: "interrupted", onError: (): void => undefined});
    expect(report!("boom")).toBe("interrupted");
  });

  it("should pass the real message through when masking is off", async () => {
    const {sdk} = sdkSpy();
    let report: ((error: unknown) => string) | undefined;
    await pipeStream(sdk, {
      toUIMessageStream: (options: any): any => {
        report = options.onError;
        return null;
      }
    }, {}, {mode: "ui"});
    expect(report!(new Error("boom"))).toBe("boom");
  });

  it("should wrap a chunk iterable", async () => {
    const {calls, sdk} = sdkSpy();
    const iterable = {
      [Symbol.asyncIterator]: (): any => {
        const parts = [{type: "a"}, {type: "b"}];
        return {
          next: (): any => parts.length > 0 ? Promise.resolve({value: parts.shift(), done: false}) : Promise.resolve({done: true})
        };
      }
    };
    await pipeStream(sdk, iterable, {}, {mode: "ui"});
    const collected: Array<any> = [];
    for await (const chunk of calls[0].stream as any) {
      collected.push(chunk);
    }
    expect(collected).toEqual([{type: "a"}, {type: "b"}]);
  });

  it("should refuse chunks on the text wire format", async () => {
    const {sdk} = sdkSpy();
    const iterable = {[Symbol.asyncIterator]: (): any => ({next: (): any => Promise.resolve({done: true})})};
    await expect(pipeStream(sdk, iterable, {}, {mode: "text"})).rejects.toThrow(/cannot be sent as a text stream/);
  });
});

describe("chunkStream", () => {

  it("should surface a failure of the source as a stream error", async () => {
    const iterable = {
      [Symbol.asyncIterator]: (): any => ({
        next: (): any => Promise.reject(new Error("source failed"))
      })
    };
    const stream = chunkStream(iterable as any);
    await expect(stream.getReader().read()).rejects.toThrow(/source failed/);
  });
});
