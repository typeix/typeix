import {createServer, request as httpRequest, IncomingMessage} from "http";
import {AddressInfo} from "net";
import {Inject, Injectable, Module, pipeServer, RootModule} from "@typeix/resty";
import {z} from "zod";
import {
  AIConfiguration,
  AIController,
  AiContext,
  AiEngine,
  AIModel,
  AiModelRegistry,
  AiTool,
  AiToolset,
  AiUsageTracker,
  Chat,
  Complete,
  Messages,
  pipeAI,
  Prompt
} from "../index";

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
      status: response.statusCode,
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

  it("should publish the services on the injector", () => {
    const injector = moduleInjector.getInjector(AIApp);
    expect(injector.get(AiModelRegistry)).toBeDefined();
    expect(injector.get(AiEngine)).toBeDefined();
    expect(injector.get(AiUsageTracker)).toBeDefined();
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
