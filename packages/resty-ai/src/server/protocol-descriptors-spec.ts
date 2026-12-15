import {createServer, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Inject, Injectable} from "@typeix/di";
import {
  getRegisteredRouteDescriptors,
  Module,
  pipeServer,
  RootModule,
  TELEMETRY
} from "@typeix/resty";
import {SwaggerModule} from "@typeix/resty-swagger";
import {
  AIConfiguration,
  AIController,
  AiTool,
  AiToolScope,
  AiToolset,
  Chat,
  Complete,
  Messages,
  pipeAI
} from "../index";
import {scanToolsets} from "../tools/scanner";

const {MockLanguageModelV4, MockProviderV4} = require("ai/test");

const USAGE = {
  inputTokens: {total: 2, noCache: 2, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 1, text: 1, reasoning: 0}
};

function fakeProvider(): any {
  const model = new MockLanguageModelV4({
    provider: "fake",
    modelId: "m1",
    doStream: async (): Promise<any> => ({
      stream: new ReadableStream({
        start(controller): void {
          controller.enqueue({type: "stream-start", warnings: []});
          controller.enqueue({type: "text-start", id: "0"});
          controller.enqueue({type: "text-delta", id: "0", delta: "ok"});
          controller.enqueue({type: "text-end", id: "0"});
          controller.enqueue({type: "finish", finishReason: "stop", usage: USAGE});
          controller.close();
        }
      })
    }),
    doGenerate: async (): Promise<any> => ({
      content: [{type: "text", text: "label"}],
      finishReason: "stop",
      usage: USAGE
    })
  });
  return new MockProviderV4({languageModels: {m1: model}});
}

@AIController({path: "/agent"})
class AgentController {
  @Chat({model: "fake>m1"})
  async chat(@Messages() messages: Array<any>): Promise<void> {
    void messages;
  }

  @Complete({path: "classify", model: "fake>m1"})
  async classify(): Promise<any> {
    return {label: "ok"};
  }
}

@AIConfiguration({
  providers: [{name: "fake", type: "factory", factory: () => fakeProvider()}],
  separator: ">",
  default: "fake>m1"
})
@RootModule({shared_providers: [], controllers: [AgentController]})
class App {
}

class TenantContext {
  id: string;
}

@Injectable()
@AiToolset({prefix: "tenant."})
class TenantTools {
  @Inject(TenantContext) private tenant: TenantContext;

  @AiTool({description: "Which tenant"})
  async which(): Promise<any> {
    return {tenant: this.tenant.id};
  }
}

@Module({providers: []})
class FeatureModule {
}

function post(port: number, path: string, body: any): Promise<{status: number; body: string}> {
  const data = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      port,
      path,
      method: "POST",
      headers: {"content-type": "application/json", "content-length": Buffer.byteLength(data)}
    }, res => {
      let text = "";
      res.on("data", chunk => text += chunk);
      res.on("end", () => resolve({status: res.statusCode as number, body: text}));
    });
    req.on("error", reject);
    req.end(data);
  });
}

describe("resty-ai protocol descriptors", () => {

  let server: ReturnType<typeof createServer>;
  let moduleInjector: any;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    moduleInjector = await pipeServer(server, App);
    await pipeAI(server, App);
    port = await new Promise<number>(resolve => server.listen(0, () => {
      resolve((server.address() as AddressInfo).port);
    }));
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it("should register every AI route as a descriptor with its wire content type", () => {
    const descriptors = getRegisteredRouteDescriptors(moduleInjector).filter(item => item.protocol === "ai");
    expect(descriptors.map(item => item.path).sort()).toEqual(["/agent/chat", "/agent/classify"]);
    const chat = descriptors.find(item => item.path === "/agent/chat");
    expect(chat!.documentation!.produces).toEqual(["text/event-stream"]);
    const complete = descriptors.find(item => item.path === "/agent/classify");
    expect(complete!.documentation!.produces).toEqual(["application/json"]);
  });

  it("should document the AI routes when protocol routes are enabled", () => {
    const document = SwaggerModule.createDocumentFromInjector(moduleInjector, {includeProtocolRoutes: true});
    expect(Object.keys(document.paths).sort()).toEqual(["/agent/chat", "/agent/classify"]);
    expect(document.paths["/agent/chat"].post.responses["200"].content!["text/event-stream"]).toBeDefined();
    const defaultDocument = SwaggerModule.createDocumentFromInjector(moduleInjector);
    expect(Object.keys(defaultDocument.paths)).toEqual([]);
  });

  it("should create an AI route span when a telemetry provider is published", async () => {
    const spans: Array<any> = [];
    const shared = moduleInjector.getSharedInjector();
    shared.set(TELEMETRY, {
      startSpan(name: string, options: any): any {
        const span = {
          name,
          options,
          attributes: {...(options?.attributes ?? {})},
          status: undefined as any,
          ended: false,
          setAttribute(key: string, value: any): void {
            span.attributes[key] = value;
          },
          recordException(): void {
            /** not expected */
          },
          setStatus(status: any): void {
            span.status = status;
          },
          end(): void {
            span.ended = true;
          }
        };
        spans.push(span);
        return span;
      }
    });
    const response = await post(port, "/agent/classify", {prompt: "hello"});
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({label: "ok"});
    const aiSpan = spans.find(item => item.name === "ai.complete /agent/classify");
    expect(aiSpan).toBeDefined();
    expect(aiSpan.attributes["ai.kind"]).toBe("complete");
    expect(aiSpan.attributes["ai.model"]).toBe("fake>m1");
    expect(aiSpan.ended).toBe(true);
    expect(spans.find(item => item.name.startsWith("HTTP"))).toBeDefined();
  });

  it("should pass context providers into a tool scope", async () => {
    const shared = moduleInjector.getSharedInjector();
    if (!shared.has(TELEMETRY)) {
      shared.set(TELEMETRY, {startSpan: (): any => ({setAttribute(): void {}, recordException(): void {}, setStatus(): void {}, end(): void {}})});
    }
    const parent = shared;
    const definition = scanToolsets({
      getAllMetadata: (): Map<any, any> => new Map([[FeatureModule, {providers: [TenantTools], controllers: []}]])
    })[0].tools[0];
    const fakeModuleInjector = {
      getInjector: (): any => parent,
      getSharedInjector: (): any => shared
    };
    const scope = new AiToolScope(fakeModuleInjector, undefined, undefined, [
      {provide: TenantContext, useValue: {id: "tenant-7"}}
    ]);
    const {instance} = await scope.instanceOf(definition);
    expect(await instance.which()).toEqual({tenant: "tenant-7"});
    expect(scope.telemetry()).toBe(shared.get(TELEMETRY));
    scope.destroy();
  });
});
