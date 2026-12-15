import {Injectable} from "@typeix/di";
import {Module, ModuleInjector} from "@typeix/modules";
import {TELEMETRY} from "@typeix/router";
import {Cached, CacheDrop, CacheWrite} from "./decorators/cache";
import {CachingConfiguration} from "./decorators/configuration";
import {MemoryCacheStore} from "./store/memory";

function collector(): {spans: Array<any>; telemetry: any} {
  const spans: Array<any> = [];
  return {
    spans,
    telemetry: {
      startSpan(name: string, options: any): any {
        const span: any = {
          name,
          options,
          attributes: {...(options?.attributes ?? {})},
          status: undefined,
          ended: false,
          setAttribute(key: string, value: any): void {
            span.attributes[key] = value;
          },
          recordException(): void {
            /** noop */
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
    }
  };
}

describe("cache telemetry", () => {

  const fake = collector();

  @Injectable()
  class Service {
    @Cached("user", {key: ([id]) => id})
    async find(id: string): Promise<any> {
      return {id};
    }

    @CacheWrite("user", {key: ([id]) => id})
    async save(id: string): Promise<{id: string}> {
      return {id};
    }

    @CacheDrop("user", {key: ([id]) => id})
    async remove(id: string): Promise<string> {
      return id;
    }
  }

  @CachingConfiguration({
    stores: {primary: {type: "memory"}},
    policies: {user: {store: "primary", ttl: 60, negativeTtl: 5}}
  })
  @Module({providers: [Service], shared_providers: [{provide: TELEMETRY, useValue: fake.telemetry}]})
  class Application {
  }

  let service: Service;
  let store: MemoryCacheStore;

  beforeAll(async () => {
    fake.spans.length = 0;
    const injector = await ModuleInjector.createAndResolve(Application, []);
    service = injector.getInjector(Application).get(Service);
    const hub = injector.getSharedInjector()!.get(require("./hub").CacheHub);
    store = hub.storeOf("primary") as MemoryCacheStore;
  });

  beforeEach(() => {
    store.clear();
    fake.spans.length = 0;
  });

  it("should trace a cache miss then a hit", async () => {
    await service.find("42");
    await service.find("42");
    expect(fake.spans.map(span => span.name)).toEqual(["cache.read user", "cache.read user"]);
    expect(fake.spans[0].attributes["cache.policy"]).toBe("user");
    expect(fake.spans[0].attributes["cache.operation"]).toBe("read");
    expect(fake.spans[0].attributes["cache.operation.method"]).toBe("Service#find");
    expect(fake.spans[0].attributes["cache.hit"]).toBe(false);
    expect(fake.spans[0].ended).toBe(true);
    expect(fake.spans[1].attributes["cache.hit"]).toBe(true);
    expect(fake.spans[1].ended).toBe(true);
  });

  it("should trace a write and a drop", async () => {
    await service.save("42");
    await service.remove("42");
    const write = fake.spans.find(span => span.name === "cache.write user");
    const drop = fake.spans.find(span => span.name === "cache.drop user");
    expect(write).toBeDefined();
    expect(write.attributes["cache.operation.method"]).toBe("Service#save");
    expect(write.attributes["cache.written"]).toBe(true);
    expect(drop).toBeDefined();
    expect(drop.attributes["cache.operation.method"]).toBe("Service#remove");
    expect(drop.attributes["cache.before"]).toBe(false);
  });
});
