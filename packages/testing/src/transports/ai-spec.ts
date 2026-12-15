import {createServer} from "http";
import {Inject, Module, RootModule, pipeServer} from "@typeix/resty";
import {
  AIConfiguration,
  AIController,
  AiEngine,
  AiUsageTracker,
  Chat,
  Complete,
  Messages,
  Prompt,
  pipeAI
} from "@typeix/resty-ai";
import {closeServer, listen, send} from "../helpers/http";
import {barrier} from "../helpers/synchronization";

const {MockLanguageModelV4, MockProviderV4} = require("ai/test");

const USAGE = {
  inputTokens: {total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 3, text: 3, reasoning: 0}
};

function textStream(text: string): ReadableStream {
  return new ReadableStream({
    start(controller): void {
      controller.enqueue({type: "stream-start", warnings: []});
      controller.enqueue({type: "text-start", id: "0"});
      controller.enqueue({type: "text-delta", id: "0", delta: text});
      controller.enqueue({type: "text-end", id: "0"});
      controller.enqueue({type: "finish", finishReason: "stop", usage: USAGE});
      controller.close();
    }
  });
}

function promptTextOf(options: any): string {
  const prompt = Array.isArray(options?.prompt) ? options.prompt : [];
  for (let index = prompt.length - 1; index >= 0; index -= 1) {
    const message = prompt[index];
    const content = message?.content;
    if (typeof content === "string" && content.length > 0) {
      return content;
    }
    if (Array.isArray(content)) {
      const text = content
        .filter((part: any) => part && part.type === "text" && typeof part.text === "string")
        .map((part: any) => part.text)
        .join("");
      if (text.length > 0) {
        return text;
      }
    }
  }
  return "hello";
}

function fakeProvider(): any {
  const model = new MockLanguageModelV4({
    provider: "fake",
    modelId: "m1",
    doStream: async (options: any): Promise<any> => {
      const text = promptTextOf(options);
      return {stream: textStream(`reply:${text}`)};
    },
    doGenerate: async (): Promise<any> => ({
      content: [{type: "text", text: "reply"}],
      finishReason: "stop",
      usage: USAGE
    })
  });
  return new MockProviderV4({languageModels: {m1: model}});
}

@AIController({path: "/ai-test"})
class TestAiController {
  @Inject() private engine: AiEngine;
  @Inject() private usage: AiUsageTracker;

  @Complete({model: "fake>m1"})
  async complete(@Prompt() prompt: string): Promise<object> {
    return {
      echo: prompt,
      engine: this.engine !== undefined,
      calls: this.usage.totals().calls
    };
  }

  @Chat({model: "fake>m1"})
  async chat(@Messages() messages: Array<any>): Promise<void> {
    void messages;
  }
}

@Module({providers: [], controllers: [TestAiController]})
class TestAiModule {
}

@AIConfiguration({
  providers: [{name: "fake", type: "factory", factory: () => fakeProvider()}],
  separator: ">",
  default: "fake>m1"
})
@RootModule({shared_providers: [], controllers: [], imports: [TestAiModule]})
class TestAiApplication {
}

function deltasOf(body: string): string {
  return body
    .split("\n")
    .filter(line => line.startsWith("data: {"))
    .map(line => JSON.parse(line.slice("data: ".length)))
    .filter(part => part.type === "text-delta")
    .map(part => part.delta)
    .join("");
}

describe("resty-ai transport over a real server", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;
  let moduleInjector: any;

  beforeAll(async () => {
    server = createServer();
    moduleInjector = await pipeServer(server, TestAiApplication);
    await pipeAI(server, TestAiApplication);
    port = await listen(server);
  });

  afterAll(async () => {
    await closeServer(server);
  });

  it("should buffer a complete call and serialise the handler result", async () => {
    const response = await send(port, {path: "/ai-test/complete", method: "POST", body: {prompt: "hello"}});
    expect(response.status).toBe(200);
    expect(response.json.echo).toBe("hello");
    expect(response.json.engine).toBe(true);
  });

  it("should stream a chat call as text/event-stream chunks", async () => {
    const response = await send(port, {
      path: "/ai-test/chat",
      method: "POST",
      body: {messages: [{role: "user", content: "hi there"}]}
    });
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("text/event-stream");
    expect(deltasOf(response.body)).toBe("reply:hi there");
  });

  it("should isolate 20 concurrent complete requests by prompt", async () => {
    const prompts = Array.from({length: 20}, (_, index) => `prompt-${index}`);
    const gate = barrier(prompts.length);
    const responses = await Promise.all(prompts.map(async prompt => {
      await gate.wait();
      return {prompt, response: await send(port, {path: "/ai-test/complete", method: "POST", body: {prompt}})};
    }));
    for (const {prompt, response} of responses) {
      expect(response.status).toBe(200);
      expect(response.json.echo).toBe(prompt);
    }
  });

  it("should isolate 20 concurrent streaming chat calls and record their usage", async () => {
    const messages = Array.from({length: 20}, (_, index) => `stream-${index}`);
    const gate = barrier(messages.length);
    const usage: AiUsageTracker = moduleInjector.getInjector(TestAiApplication).get(AiUsageTracker);
    const callsBefore = usage.totals().calls;
    const responses = await Promise.all(messages.map(async message => {
      await gate.wait();
      return {
        message,
        response: await send(port, {
          path: "/ai-test/chat",
          method: "POST",
          body: {messages: [{role: "user", content: message}]}
        })
      };
    }));
    for (const {message, response} of responses) {
      expect(response.status).toBe(200);
      expect(deltasOf(response.body)).toBe(`reply:${message}`);
    }
    expect(usage.totals().calls - callsBefore).toBeGreaterThanOrEqual(messages.length);
  });

  it("should refuse an invalid payload with 400", async () => {
    const response = await send(port, {
      path: "/ai-test/complete",
      method: "POST",
      body: {messages: [{content: "no role"}]}
    });
    expect(response.status).toBe(400);
  });
});
