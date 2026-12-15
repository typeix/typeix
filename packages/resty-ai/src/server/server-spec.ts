import {createServer, request as httpRequest, IncomingMessage} from "http";
import {AddressInfo} from "net";
import {getRouteDefinitions, Inject, Injectable, Module, pipeServer, RootModule} from "@typeix/resty";
import {z} from "zod";
import {
  AIConfiguration,
  AIController,
  AiContext,
  AiEngine,
  AIModel,
  AiModelRegistry,
  AiTool,
  AiToolScope,
  AiToolset,
  AiUsageTracker,
  Chat,
  Complete,
  Messages,
  pipeAI,
  Prompt
} from "../index";
import * as AIInterfaces from "../interfaces";
import {getAIRouteDefinitions} from "./document";

/**
 * The SDK test doubles live behind the `ai/test` subpath, which Node resolves at runtime but the
 * CommonJS resolution this package compiles with does not - hence the require, and hence the
 * untyped binding rather than an import that would not typecheck.
 */
const {MockLanguageModelV4, MockProviderV4} = require("ai/test");

/**
 * The v4 usage shape, nested per token direction.
 */
const USAGE = {
  inputTokens: {total: 11, noCache: 11, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 7, text: 7, reasoning: 0}
};

/**
 * A stream of v4 stream parts carrying `text` in `chunks` deltas.
 *
 * A fresh stream per call: a `ReadableStream` has a single consumer, so every request needs its own.
 */
function textStream(text: string, chunks: number): ReadableStream {
  const parts: Array<any> = [{type: "stream-start", warnings: []}, {type: "text-start", id: "0"}];
  const size = Math.max(1, Math.ceil(text.length / chunks));
  for (let index = 0; index < text.length; index += size) {
    parts.push({type: "text-delta", id: "0", delta: text.slice(index, index + size)});
  }
  parts.push({type: "text-end", id: "0"});
  parts.push({type: "finish", finishReason: "stop", usage: USAGE});
  return new ReadableStream({
    start(controller): void {
      for (const part of parts) {
        controller.enqueue(part);
      }
      controller.close();
    }
  });
}

/**
 * A provider that answers from memory, so no spec touches a network.
 */
function fakeProvider(options: {text?: string; chunks?: number; error?: Error} = {}): any {
  const text = options.text ?? "Hello from resty-ai";
  const model = new MockLanguageModelV4({
    provider: "fake",
    modelId: "m1",
    doStream: async (): Promise<any> => {
      if (options.error !== undefined) {
        throw options.error;
      }
      return {stream: textStream(text, options.chunks ?? 3)};
    },
    doGenerate: async (): Promise<any> => {
      if (options.error !== undefined) {
        throw options.error;
      }
      return {content: [{type: "text", text}], finishReason: "stop", usage: USAGE};
    }
  });
  return new MockProviderV4({languageModels: {m1: model, mini: model}});
}

/**
 * The abort signal of the call in flight, captured so a spec can prove the client disconnect
 * reached the model and not only the response.
 */
let lastSignal: AbortSignal | undefined;

/** the tool call the next stream emits, set per test */
let pendingTool: {toolCallId: string; toolName: string; input?: any} | undefined;

/**
 * A provider that streams slowly, so a client can disconnect while the response is still open.
 *
 * The loop stops on the abort signal, which is what a well behaved provider does - and what keeps
 * the spec from leaving a stream running after the assertion.
 */
function slowProvider(chunks: number, delayMs: number): any {
  const model = new MockLanguageModelV4({
    provider: "fake",
    modelId: "m1",
    doStream: async (options: any): Promise<any> => {
      lastSignal = options.abortSignal;
      return {
        stream: new ReadableStream({
          async start(controller): Promise<void> {
            controller.enqueue({type: "stream-start", warnings: []});
            controller.enqueue({type: "text-start", id: "0"});
            for (let index = 0; index < chunks; index++) {
              if (lastSignal?.aborted === true) {
                break;
              }
              await new Promise(resolve => setTimeout(resolve, delayMs));
              controller.enqueue({type: "text-delta", id: "0", delta: "x"});
            }
            controller.enqueue({type: "text-end", id: "0"});
            controller.close();
          }
        })
      };
    },
    doGenerate: async (): Promise<any> => ({content: [], finishReason: "stop", usage: USAGE})
  });
  return new MockProviderV4({languageModels: {m1: model}});
}

/**
 * A provider that calls one tool, so the tool loop runs against the real SDK rather than against a
 * hand built tool set.
 *
 * The v4 stream carries the input JSON encoded, and `finishReason: "tool-calls"` is what tells the
 * SDK the step ended on a tool rather than on text.
 */
function toolProvider(): any {
  const model = new MockLanguageModelV4({
    provider: "fake",
    modelId: "m1",
    doStream: async (): Promise<any> => {
      const parts: Array<any> = [{type: "stream-start", warnings: []}];
      if (pendingTool !== undefined) {
        parts.push({
          type: "tool-call",
          toolCallId: pendingTool.toolCallId,
          toolName: pendingTool.toolName,
          input: JSON.stringify(pendingTool.input ?? {})
        });
      } else {
        parts.push(
          {type: "text-start", id: "0"},
          {type: "text-delta", id: "0", delta: "ok"},
          {type: "text-end", id: "0"}
        );
      }
      parts.push({type: "finish", finishReason: pendingTool === undefined ? "stop" : "tool-calls", usage: USAGE});
      return {
        stream: new ReadableStream({
          start(controller): void {
            for (const part of parts) {
              controller.enqueue(part);
            }
            controller.close();
          }
        })
      };
    },
    doGenerate: async (): Promise<any> => ({content: [], finishReason: "stop", usage: USAGE})
  });
  return new MockProviderV4({languageModels: {m1: model}});
}

/**
 * What the middleware chain and the provider saw, in order.
 */
const middlewareCalls: Array<any> = [];

/**
 * A middleware that rewrites the temperature and records what it was handed.
 *
 * The end to end case is the hand off: `@AIConfiguration({middleware})` is read at boot, given to
 * `createProviderRegistry`, and applied to the model a route calls. Nothing in this package wraps a
 * model itself, so a middleware that fires proves the whole chain and not only the configuration.
 *
 * @param temperature the value the provider should be called with
 */
function temperatureMiddleware(temperature: number): any {
  return {
    specificationVersion: "v4",
    transformParams: async ({type, params}: any): Promise<any> => {
      middlewareCalls.push({hook: "transform", type, temperature: params.temperature});
      return {...params, temperature};
    }
  };
}

/**
 * A provider that reports the temperature it was finally called with.
 */
function middlewareProvider(): any {
  const model = new MockLanguageModelV4({
    provider: "fake",
    modelId: "m1",
    doStream: async (options: any): Promise<any> => {
      middlewareCalls.push({hook: "doStream", temperature: options.temperature});
      return {stream: textStream("middleware ok", 2)};
    },
    doGenerate: async (options: any): Promise<any> => {
      middlewareCalls.push({hook: "doGenerate", temperature: options.temperature});
      return {content: [{type: "text", text: "middleware ok"}], finishReason: "stop", usage: USAGE};
    }
  });
  return new MockProviderV4({languageModels: {m1: model}});
}

@Injectable()
class Notes {
  private readonly items: Array<string> = ["first"];

  list(): Array<string> {
    return this.items;
  }
}

@AiToolset({prefix: "note."})
class NoteTools {
  @Inject() private notes: Notes;

  @AiTool({description: "List the notes", inputSchema: z.object({limit: z.number().optional()})})
  async list(input: {limit?: number}): Promise<any> {
    const notes = this.notes.list();
    return {notes: input?.limit === undefined ? notes : notes.slice(0, input.limit)};
  }
}

@AIController({path: "/ai", providers: [NoteTools]})
class AgentController {
  @Inject() private engine: AiEngine;
  @Inject() private registry: AiModelRegistry;
  @Inject() private usage: AiUsageTracker;

  /** declarative: the wrapper builds the call from the decorator and the parameters */
  @Chat({model: "fake>m1"})
  async chat(@Messages() messages: Array<any>, @AiContext() context: any): Promise<void> {
    void messages;
    void context;
  }

  /** buffered: the return value travels back through the router */
  @Complete({model: "fake>mini"})
  async complete(@Prompt() prompt: string): Promise<any> {
    return {
      echo: prompt,
      engine: this.engine !== undefined,
      providers: this.registry.providerNames(),
      tools: this.registry.list().length
    };
  }

  /** the raw text wire format */
  @Chat({path: "/text", stream: "text"})
  async text(@Messages() messages: Array<any>): Promise<void> {
    void messages;
  }

  /** a model named on the parameter, delivered as an instance */
  @Chat({path: "/model"})
  async withModel(@AIModel("fake>mini") model: any, @Messages() messages: Array<any>): Promise<any> {
    return this.engine.stream({model, messages});
  }
}

@Module({providers: [Notes, NoteTools], controllers: [AgentController]})
class AgentModule {
}

@AIConfiguration({
  providers: [{name: "fake", type: "factory", factory: () => fakeProvider()}],
  separator: ">",
  default: "fake>m1"
})
@RootModule({shared_providers: [], controllers: [], imports: [AgentModule]})
class AIApp {
}

@AIController({path: "/failing"})
class FailingController {
  @Inject() private engine: AiEngine;

  @Chat({model: "fake>m1"})
  async chat(@Messages() messages: Array<any>): Promise<void> {
    void messages;
  }

  /** a buffered call fails before a single byte is written, so the status is still changeable */
  @Complete({model: "fake>m1"})
  async complete(@Prompt() prompt: string): Promise<any> {
    return this.engine.generate({prompt});
  }
}

@Module({providers: [], controllers: [FailingController]})
class FailingModule {
}

@AIConfiguration({
  providers: [{name: "fake", type: "factory", factory: () => fakeProvider({error: new Error("provider is down")})}],
  separator: ">",
  errorMasking: true,
  maskedMessage: "The service is unavailable."
})
@RootModule({shared_providers: [], controllers: [], imports: [FailingModule]})
class FailingApp {
}

@AIController({path: "/limited"})
class LimitedController {
  @Chat({model: "fake>m1"})
  async chat(@Messages() messages: Array<any>): Promise<void> {
    void messages;
  }
}

@Module({providers: [], controllers: [LimitedController]})
class LimitedModule {
}

@AIConfiguration({
  providers: [{name: "fake", type: "factory", factory: () => fakeProvider()}],
  separator: ">",
  limits: {maxBodyBytes: 64}
})
@RootModule({shared_providers: [], controllers: [], imports: [LimitedModule]})
class LimitedApp {
}

@AIController({path: "/unknown"})
class UnknownController {
  @Chat({model: "nowhere>m1"})
  async chat(@Messages() messages: Array<any>): Promise<void> {
    void messages;
  }
}

@Module({providers: [], controllers: [UnknownController]})
class UnknownModule {
}

@AIConfiguration({
  providers: [{name: "fake", type: "factory", factory: () => fakeProvider()}],
  separator: ">",
  strict: true
})
@RootModule({shared_providers: [], controllers: [], imports: [UnknownModule]})
class UnknownApp {
}

/**
 * The text of a UI message stream, reassembled from its deltas.
 * @param body the response body
 */
function deltasOf(body: string): string {
  return body
    .split("\n")
    .filter(line => line.startsWith("data: {"))
    .map(line => JSON.parse(line.slice("data: ".length)))
    .filter(part => part.type === "text-delta")
    .map(part => part.delta)
    .join("");
}

/**
 * Wait for a condition, polling.
 *
 * The disconnect assertion has no event to await - the abort happens inside the request handler -
 * so the spec polls rather than sleeps a fixed amount.
 */
async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

/**
 * What the interceptors saw, in order.
 */
const interceptorCalls: Array<string> = [];

/**
 * A global interceptor that only observes.
 *
 * Returning `undefined` is what lets the chain continue: the first *return* is the one that wins,
 * and calling `method.handler()` here would jump straight to the final handler and skip every
 * interceptor registered after this one.
 */
class GlobalRecorder {
  async invoke(method: any): Promise<any> {
    interceptorCalls.push(`global ${method.route?.method} ${method.route?.url?.pathname}`);
    return undefined;
  }
}

class ControllerRecorder {
  async invoke(method: any): Promise<any> {
    interceptorCalls.push(`controller ${method.route?.method} ${method.route?.url?.pathname}`);
    return undefined;
  }
}

/** A gating interceptor: it answers, so the model is never reached. */
class Denier {
  async invoke(method: any): Promise<any> {
    method.response.statusCode = 403;
    interceptorCalls.push("denied");
    return {message: "denied", statusCode: 403};
  }
}

@AIController({path: "/guarded", interceptors: [ControllerRecorder]})
class GuardedController {
  @Chat({model: "fake>m1"})
  async chat(@Messages() messages: Array<any>): Promise<void> {
    void messages;
  }
}

@AIController({path: "/denied", interceptors: [Denier]})
class DeniedController {
  @Chat({model: "fake>m1"})
  async chat(@Messages() messages: Array<any>): Promise<void> {
    void messages;
  }
}

@Module({providers: [], controllers: [GuardedController, DeniedController]})
class GuardedModule {
}

@AIConfiguration({providers: [{name: "fake", type: "factory", factory: () => fakeProvider()}], separator: ">"})
@RootModule({shared_providers: [], controllers: [], imports: [GuardedModule]})
class GuardedApp {
}

@AIController({path: "/slow"})
class SlowController {
  @Chat({model: "fake>m1"})
  async chat(@Messages() messages: Array<any>): Promise<void> {
    void messages;
  }
}

@Module({providers: [], controllers: [SlowController]})
class SlowModule {
}

@AIConfiguration({
  providers: [{name: "fake", type: "factory", factory: () => slowProvider(80, 25)}],
  separator: ">"
})
@RootModule({shared_providers: [], controllers: [], imports: [SlowModule]})
class SlowApp {
}

@AiToolset()
class RecordingTools {
  @Inject() private notes: Notes;

  @AiTool({description: "List the notes", inputSchema: z.object({limit: z.number().optional()})})
  async list(input: any, execution: any): Promise<any> {
    void execution;
    return {notes: this.notes.list()};
  }

  @AiTool({description: "Always fails", inputSchema: z.object({reason: z.string().optional()})})
  async boom(input: any): Promise<any> {
    throw new Error("tool exploded");
  }
}

@AIController({path: "/loop", providers: [RecordingTools]})
class LoopController {
  @Chat({model: "fake>m1", tools: ["list"]})
  async chat(@Messages() messages: Array<any>): Promise<void> {
    void messages;
  }

  @Chat({path: "/boom", model: "fake>m1", tools: ["boom"]})
  async boom(@Messages() messages: Array<any>): Promise<void> {
    void messages;
  }
}

@Module({providers: [Notes, RecordingTools], controllers: [LoopController]})
class LoopModule {
}

@AIConfiguration({providers: [{name: "fake", type: "factory", factory: toolProvider}], separator: ">"})
@RootModule({shared_providers: [], controllers: [], imports: [LoopModule]})
class LoopApp {
}

@AIController({path: "/middleware"})
class MiddlewareController {
  @Inject() private engine: AiEngine;

  @Chat({model: "fake>m1"})
  async chat(@Messages() messages: Array<any>): Promise<void> {
    void messages;
  }

  /** a buffered call, so the chain is exercised on the `generateText` side as well */
  @Complete({model: "fake>m1"})
  async complete(@Prompt() prompt: string): Promise<any> {
    const result = await this.engine.generate({prompt, model: "fake>m1"});
    return {text: await result.text};
  }
}

@Module({providers: [], controllers: [MiddlewareController]})
class MiddlewareModule {
}

@AIConfiguration({
  providers: [{name: "fake", type: "factory", factory: middlewareProvider}],
  separator: ">",
  middleware: [temperatureMiddleware(0.25)]
})
@RootModule({shared_providers: [], controllers: [], imports: [MiddlewareModule]})
class MiddlewareApp {
}

interface HttpResult {
  status: number;
  body: string;
  headers: Record<string, any>;
}

function collect(response: IncomingMessage): Promise<HttpResult> {
  return new Promise(resolve => {
    const chunks: Array<Buffer> = [];
    response.on("data", chunk => chunks.push(chunk));
    response.on("end", () => resolve({
      status: response.statusCode!,
      body: Buffer.concat(chunks).toString("utf8"),
      headers: response.headers
    }));
  });
}

function post(port: number, path: string, payload: any, headers: Record<string, string> = {}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const data = payload === undefined ? "" : JSON.stringify(payload);
    const request = httpRequest({
      port,
      path,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(data),
        ...headers
      }
    }, response => collect(response).then(resolve, reject));
    request.on("error", reject);
    request.write(data);
    request.end();
  });
}

function listen(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise(resolve => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
}

function close(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()));
}

describe("pipeAI", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;
  let moduleInjector: any;

  beforeAll(async () => {
    server = createServer();
    moduleInjector = await pipeServer(server, AIApp);
    await pipeAI(server, AIApp);
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should stream a chat completion as UI message chunks", async () => {
    const result = await post(port, "/ai/chat", {messages: [{role: "user", content: "hi"}]});
    expect(result.status).toBe(200);
    expect(result.headers["content-type"]).toContain("text/event-stream");
    expect(result.body).toContain("text-delta");
    expect(result.body).toContain("finish");
    expect(deltasOf(result.body)).toBe("Hello from resty-ai");
  });

  it("should stream the raw text wire format", async () => {
    const result = await post(port, "/ai/text", {messages: [{role: "user", content: "hi"}]});
    expect(result.status).toBe(200);
    expect(result.headers["content-type"]).toContain("text/plain");
    expect(result.body).toBe("Hello from resty-ai");
  });

  it("should buffer a complete call and serialise the return value", async () => {
    const result = await post(port, "/ai/complete", {prompt: "hello"});
    expect(result.status).toBe(200);
    const body = JSON.parse(result.body);
    expect(body.echo).toBe("hello");
    expect(body.engine).toBe(true);
    expect(body.providers).toEqual(["fake"]);
  });

  it("should stream a call the handler built itself", async () => {
    const result = await post(port, "/ai/model", {messages: [{role: "user", content: "hi"}]});
    expect(result.status).toBe(200);
    expect(result.headers["content-type"]).toContain("text/event-stream");
    expect(deltasOf(result.body)).toBe("Hello from resty-ai");
  });

  it("should fall back to the last user message when no prompt was sent", async () => {
    const result = await post(port, "/ai/complete", {messages: [{role: "user", content: "hi there"}]});
    expect(JSON.parse(result.body).echo).toBe("hi there");
  });

  it("should read the text of UI message parts", async () => {
    const result = await post(port, "/ai/complete", {messages: [{role: "user", parts: [{type: "text", text: "ui hi"}]}]});
    expect(JSON.parse(result.body).echo).toBe("ui hi");
  });

  it("should accept a bare string payload", async () => {
    const result = await post(port, "/ai/complete", "hello");
    expect(JSON.parse(result.body).echo).toBe("hello");
  });

  it("should refuse a payload with neither a prompt nor a user message", async () => {
    const result = await post(port, "/ai/complete", {messages: [{content: "no role"}]});
    expect(result.status).toBe(400);
  });

  it("should refuse messages that are not a list", async () => {
    const result = await post(port, "/ai/chat", {messages: "nope"});
    expect(result.status).toBe(400);
  });

  it("should record what the call cost", async () => {
    const usage: AiUsageTracker = moduleInjector.getInjector(AIApp).get(AiUsageTracker);
    const totals = usage.totals();
    expect(totals.calls).toBeGreaterThan(0);
    expect(totals.inputTokens).toBeGreaterThan(0);
    expect(usage.snapshot()[0].model).toBe("fake>m1");
    expect(usage.snapshot()[0].route).toContain("/ai/chat");
  });

  it("should refuse a payload without messages", async () => {
    const result = await post(port, "/ai/chat", {nope: true});
    expect(result.status).toBe(400);
    expect(JSON.parse(result.body).message).toContain("messages");
  });

  it("should refuse an empty body", async () => {
    const result = await post(port, "/ai/chat", undefined);
    expect(result.status).toBe(400);
  });

  it("should publish the services on the shared injector", () => {
    const root = moduleInjector.getInjector(AIApp);
    const feature = moduleInjector.getInjector(AgentModule);
    const shared = moduleInjector.getSharedInjector();
    expect(shared.get(AiModelRegistry)).toBeInstanceOf(AiModelRegistry);
    expect(shared.get(AiEngine)).toBeInstanceOf(AiEngine);
    expect(shared.get(AiUsageTracker)).toBeInstanceOf(AiUsageTracker);
    /**
     * The point of the shared injector: `AgentController` lives in an imported module, and the module
     * injectors are siblings, so nothing published on the root module injector would reach it.
     */
    expect(feature.get(AiEngine)).toBe(root.get(AiEngine));
    expect(feature.get(AiEngine)).toBe(shared.get(AiEngine));
    expect(feature.get(AiUsageTracker)).toBe(shared.get(AiUsageTracker));
    /** the services are keyed by class token only, no string alias exists to fall out of sync */
    expect(shared.has("@typeix:ai:engine")).toBe(false);
    expect(shared.has("@typeix:ai:modelRegistry")).toBe(false);
    expect(shared.has("@typeix:ai:usage")).toBe(false);
    /** the scanned tool set is engine state, not a published service */
    expect(shared.has("@typeix:ai:tools")).toBe(false);
  });

  it("should expose the scanned tools through the engine, not through a token", async () => {
    const shared = moduleInjector.getSharedInjector();
    const tools = shared.get(AiEngine).toolSet(new AiToolScope(moduleInjector, {}, {}));

    expect(tools).toBeDefined();
    /** nothing to inject: the package surface has no tool token at all */
    expect(Object.keys(AIInterfaces)).not.toContain("AI_TOOLS");
  });

  it("should let a controller of an imported module resolve the engine", async () => {
    const result = await post(port, "/ai/complete", {prompt: "hello"});
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body).engine).toBe(true);
  });

  it("should hand the routes it serves to a document builder", () => {
    /**
     * `pipeAI` registers a router rule per route, so resty's own scanner - the one
     * `SwaggerModule.createDocumentFromInjector` reads - sees none of them. `getAIRouteDefinitions`
     * is what closes that gap, and it has to name the paths the specs above reach over http.
     */
    expect(getRouteDefinitions(moduleInjector)).toEqual([]);
    const documented = getAIRouteDefinitions(moduleInjector, AIApp).map(item => item.path).sort();
    expect(documented).toEqual(["/ai/chat", "/ai/complete", "/ai/model", "/ai/text"]);
    for (const served of ["/ai/chat", "/ai/text", "/ai/complete", "/ai/model"]) {
      expect(documented).toContain(served);
    }
  });

  it("should rebuild and republish the registry when the argument sets a graph key", async () => {
    @AIController({path: "/override"})
    class OverrideController {
      @Complete({model: "other>m1"})
      async complete(@Prompt() prompt: string): Promise<any> {
        return {echo: prompt};
      }
    }

    @AIConfiguration({
      providers: [{name: "fake", type: "factory", factory: () => fakeProvider()}],
      separator: ">",
      default: "fake>m1"
    })
    @RootModule({shared_providers: [], controllers: [OverrideController]})
    class OverrideApp {
    }

    const overrideServer = createServer();
    try {
      await pipeServer(overrideServer, OverrideApp);
      await pipeAI(overrideServer, OverrideApp, {
        providers: [{name: "other", type: "factory", factory: () => fakeProvider()}],
        default: "other>m1"
      });
      const shared = ((OverrideApp as any)["@typeix:moduleInjector"]).getSharedInjector();
      /** `mergeAIConfiguration` adds a provider by name, so the argument extends the declaration */
      expect(shared.get(AiModelRegistry).providerNames()).toEqual(["fake", "other"]);
      /** the republished registry is the one the republished engine was built with */
      expect(shared.get(AiModelRegistry).has("other>m1")).toBe(true);
      expect((shared.get(AiEngine) as any).registry).toBe(shared.get(AiModelRegistry));
    } finally {
      overrideServer.close();
    }
  });

  it("should refuse useSyncInjector with @AIConfiguration", async () => {
    @AIConfiguration({providers: [{name: "fake", type: "factory", factory: () => fakeProvider()}]})
    @RootModule({shared_providers: [], controllers: []})
    class SyncApp {
    }
    const syncServer = createServer();
    try {
      await expect(pipeServer(syncServer, SyncApp, {useSyncInjector: true}))
        .rejects.toThrow(/useSyncInjector/);
    } finally {
      syncServer.close();
    }
  });

  it("should refuse to pipe an application that was not piped first", async () => {
    class Late {
    }

    await expect(pipeAI(createServer(), Late)).rejects.toThrow(/pipeServer/);
  });
});

describe("pipeAI payload limit", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    await pipeServer(server, LimitedApp);
    await pipeAI(server, LimitedApp);
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should refuse a payload over the configured limit", async () => {
    const result = await post(port, "/limited/chat", {messages: [{role: "user", content: "x".repeat(200)}]});
    expect(result.status).toBe(413);
    expect(JSON.parse(result.body).message).toContain("exceeds the limit");
  });
});

describe("pipeAI failure handling", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    await pipeServer(server, FailingApp);
    await pipeAI(server, FailingApp);
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should mask a provider failure of a buffered call", async () => {
    const result = await post(port, "/failing/complete", {prompt: "hi"});
    expect(result.status).toBe(500);
    const body = JSON.parse(result.body);
    expect(body.message).toBe("The service is unavailable.");
    expect(body.correlationId).toBeDefined();
  });

  it("should report a provider failure of a stream in band", async () => {
    const result = await post(port, "/failing/chat", {messages: [{role: "user", content: "hi"}]});
    expect(result.status).toBe(200);
    expect(result.headers["content-type"]).toContain("text/event-stream");
    expect(result.body).toContain("error");
    expect(result.body).toContain("The service is unavailable.");
  });
});

describe("pipeAI boot diagnostics", () => {

  it("should throw in strict mode when a model no provider serves", async () => {
    const server = createServer();
    await pipeServer(server, UnknownApp);
    await expect(pipeAI(server, UnknownApp)).rejects.toThrow(/no declared provider serves/);
    await close(server);
  });

  it("should ignore a second pipeAI call on the same application", async () => {
    const server = createServer();
    await pipeServer(server, AIApp);
    const injector = (await pipeAI(server, AIApp)) as any;
    expect(injector).toBeDefined();
    await close(server);
  });
});

describe("pipeAI interceptor coverage", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    interceptorCalls.length = 0;
    server = createServer();
    await pipeServer(server, GuardedApp, {interceptors: [GlobalRecorder]});
    await pipeAI(server, GuardedApp);
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should run the global and the controller interceptor on an AI route", async () => {
    const result = await post(port, "/guarded/chat", {messages: [{role: "user", content: "hi"}]});
    expect(result.status).toBe(200);
    expect(interceptorCalls.map(item => item.split(" ")[0])).toEqual(["global", "controller"]);
    expect(interceptorCalls.join(" ")).toContain("/guarded/chat");
  });

  it("should let a gating interceptor refuse before the model is reached", async () => {
    const result = await post(port, "/denied/chat", {messages: [{role: "user", content: "hi"}]});
    expect(result.status).toBe(403);
    expect(JSON.parse(result.body).message).toBe("denied");
    expect(interceptorCalls[interceptorCalls.length - 1]).toBe("denied");
  });
});

describe("pipeAI client disconnect", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    await pipeServer(server, SlowApp);
    await pipeAI(server, SlowApp);
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should abort the generation when the client goes away", async () => {
    lastSignal = undefined;
    const data = JSON.stringify({messages: [{role: "user", content: "hi"}]});
    await new Promise<void>(resolve => {
      const request = httpRequest({
        port,
        path: "/slow/chat",
        method: "POST",
        headers: {"content-type": "application/json", "content-length": Buffer.byteLength(data)}
      }, response => {
        response.once("data", () => {
          request.destroy();
          resolve();
        });
      });
      request.on("error", () => resolve());
      request.write(data);
      request.end();
    });
    await waitFor(() => lastSignal?.aborted === true);
    expect((lastSignal as any)?.aborted).toBe(true);
  });

  it("should still serve the next request after a disconnect", async () => {
    const result = await post(port, "/slow/chat", {messages: [{role: "user", content: "hi"}]});
    expect(result.status).toBe(200);
    expect(deltasOf(result.body).length).toBe(80);
  });
});

describe("pipeAI tool loop", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    await pipeServer(server, LoopApp);
    await pipeAI(server, LoopApp);
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should put the tools a route allows into the call", async () => {
    pendingTool = {toolCallId: "call-1", toolName: "list", input: {limit: 1}};
    const result = await post(port, "/loop/chat", {messages: [{role: "user", content: "hi"}]});
    expect(result.status).toBe(200);
    expect(result.body).toContain("tool-input-available");
    /**
     * The SDK reports a tool call it cannot resolve as a `tool-input-error` part, naming the tools
     * that were available - so the absence of one is the proof that the tool set this route built
     * reached `streamText`: scanning, building and the allowlist in a single assertion.
     *
     * `MockLanguageModelV4` does not drive the execution itself: a standalone probe against the SDK
     * shows a registered tool producing no part at all and an unregistered one producing an error,
     * with `execute` never called in either case. The execution chain is therefore covered against
     * the real `tool()` in tools-spec, where it does not depend on the double.
     */
    expect(result.body).not.toMatch(/tool-(input|output)-error/);
  });

  it("should leave out a tool the route did not allow", async () => {
    pendingTool = {toolCallId: "call-2", toolName: "list", input: {}};
    const result = await post(port, "/loop/boom", {messages: [{role: "user", content: "hi"}]});
    expect(result.status).toBe(200);
    /**
     * The SDK names what was actually available, so this asserts the allowlist reached the call and
     * not only that something went wrong: `Available tools: boom`.
     */
    expect(result.body).toContain("tool-input-error");
    expect(result.body).toContain("Available tools: boom");
  });

  it("should stream normally when the model calls no tool", async () => {
    pendingTool = undefined;
    const result = await post(port, "/loop/chat", {messages: [{role: "user", content: "hi"}]});
    expect(result.status).toBe(200);
    expect(deltasOf(result.body)).toBe("ok");
  });
});

describe("pipeAI middleware", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    await pipeServer(server, MiddlewareApp);
    await pipeAI(server, MiddlewareApp);
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should run the configured middleware on a streamed call", async () => {
    middlewareCalls.length = 0;
    const result = await post(port, "/middleware/chat", {messages: [{role: "user", content: "hi"}]});
    expect(result.status).toBe(200);
    expect(deltasOf(result.body)).toBe("middleware ok");
    /**
     * Neither the route nor the application set a temperature, so the only value the provider could
     * have been called with is the one the middleware rewrote it to: the chain reached the model,
     * and not only the configuration.
     */
    expect(middlewareCalls).toEqual([
      {hook: "transform", type: "stream", temperature: undefined},
      {hook: "doStream", temperature: 0.25}
    ]);
  });

  it("should run the configured middleware on a buffered call", async () => {
    middlewareCalls.length = 0;
    const result = await post(port, "/middleware/complete", {prompt: "hi"});
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body).text).toBe("middleware ok");
    expect(middlewareCalls).toEqual([
      {hook: "transform", type: "generate", temperature: undefined},
      {hook: "doGenerate", temperature: 0.25}
    ]);
  });
});
