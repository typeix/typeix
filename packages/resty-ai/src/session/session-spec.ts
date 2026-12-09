import {Inject, Injectable, Injector, verifyProvider} from "@typeix/di";
import {AiTool, AiToolset} from "../decorators/tools";
import {scanToolsets} from "../tools/scanner";
import {AiToolScope} from "./scope";
import {AiUsageTracker} from "./usage";

@Injectable()
class Notes {
  private readonly items: Array<string> = ["first", "second"];

  list(): Array<string> {
    return this.items;
  }
}

@AiToolset()
class NoteTools {
  @Inject() private notes: Notes;

  @AiTool({description: "List"})
  async list(input: any): Promise<any> {
    return this.notes.list();
  }
}

class FeatureModule {
}

/**
 * Two fakes of different classes: the scope publishes them under their constructor, and one class
 * for both would collide in the injector.
 */
class FakeRequest {
}

class FakeResponse {
}

/**
 * A module injector that hands out one parent injector for every module.
 * @param parent the injector the toolset instances are built from
 */
function moduleInjectorOf(parent: Injector): any {
  return {getInjector: (): Injector => parent};
}

describe("AiToolScope", () => {

  let parent: Injector;
  let definition: any;

  beforeAll(async () => {
    parent = new Injector();
    await parent.createAndResolve(verifyProvider(Notes), []);
    const toolsets = scanToolsets({
      getAllMetadata: (): Map<any, any> => new Map([[FeatureModule, {providers: [NoteTools], controllers: []}]])
    });
    definition = toolsets[0].tools[0];
  });

  afterAll(() => {
    parent.destroy();
  });

  it("should build a toolset instance with its injected dependencies", async () => {
    const scope = new AiToolScope(moduleInjectorOf(parent), new FakeRequest(), new FakeResponse());
    const {instance} = await scope.instanceOf(definition);
    expect(instance).toBeInstanceOf(NoteTools);
    expect(await instance.list({})).toEqual(["first", "second"]);
    expect(scope.has(FeatureModule)).toBe(true);
    scope.destroy();
  });

  it("should build the instance once per request", async () => {
    const scope = new AiToolScope(moduleInjectorOf(parent), new FakeRequest(), new FakeResponse());
    const first = await scope.instanceOf(definition);
    const second = await scope.instanceOf(definition);
    expect(second.instance).toBe(first.instance);
    scope.destroy();
  });

  it("should refuse a tool once the request is over", async () => {
    const scope = new AiToolScope(moduleInjectorOf(parent), new FakeRequest(), new FakeResponse());
    scope.destroy();
    scope.destroy();
    await expect(scope.instanceOf(definition)).rejects.toThrow(/already destroyed/);
  });

  it("should name the module when it was never initialized", async () => {
    const scope = new AiToolScope({getInjector: (): any => undefined}, new FakeRequest(), new FakeResponse());
    await expect(scope.instanceOf(definition)).rejects.toThrow(/is not initialized/);
    scope.destroy();
  });
});

describe("AiUsageTracker", () => {

  it("should record, sum and reset", () => {
    const tracker = new AiUsageTracker();
    tracker.record({model: "fake>m1", route: "POST /ai/chat", at: 1, inputTokens: 3, outputTokens: 4, totalTokens: 7});
    tracker.record({model: "fake>m2", at: 2, inputTokens: 1, outputTokens: 1, totalTokens: 2});
    expect(tracker.totals()).toEqual({calls: 2, inputTokens: 4, outputTokens: 5, totalTokens: 9});
    expect(tracker.snapshot()).toHaveLength(2);
    expect(tracker.where(record => record.model === "fake>m1")).toHaveLength(1);
    tracker.reset();
    expect(tracker.totals().calls).toBe(0);
  });

  it("should count a call that reported nothing", () => {
    const tracker = new AiUsageTracker();
    tracker.record({model: "unknown", at: 1});
    expect(tracker.totals()).toEqual({calls: 1, inputTokens: 0, outputTokens: 0, totalTokens: 0});
  });

  it("should keep the buffer bounded", () => {
    const tracker = new AiUsageTracker();
    for (let index = 0; index < 1200; index++) {
      tracker.record({model: "fake>m1", at: index});
    }
    expect(tracker.snapshot()).toHaveLength(1000);
    expect(tracker.snapshot()[0].at).toBe(200);
  });

  it("should hand out a copy, not the buffer", () => {
    const tracker = new AiUsageTracker();
    tracker.record({model: "fake>m1", at: 1});
    tracker.snapshot().push({model: "injected", at: 2});
    expect(tracker.totals().calls).toBe(1);
  });
});
