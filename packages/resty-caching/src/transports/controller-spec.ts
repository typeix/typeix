import {Controller, DELETE, GET, POST, RootModule, PathParam, fakeHttpServer, FakeServerApi} from "@typeix/resty";
import {Injectable} from "@typeix/di";
import {Cached, CacheDrop, CacheWrite, CachingConfiguration} from "../index";
import {CacheHub} from "../hub";
import {MemoryCacheStore} from "../store/memory";

/**
 * Caching a controller method through a real request.
 *
 * This is the transport the README names and the one that could actually break the package: resty
 * builds a controller's interceptor again for **every** request, so any state held on the interceptor
 * instance would be reset each time and nothing would ever be served from the cache - silently, with
 * no error. The package keeps its state on the hub and resolves it through `method.injector`, which
 * is the claim under test here.
 *
 * `@typeix/resty` is a devDependency only. Nothing outside this file touches HTTP, which is what lets
 * the same decorator cache a service and a controller.
 */
describe("caching a controller method over http", () => {

  let finds = 0;
  let saves = 0;
  let drops = 0;

  @Injectable()
  class Users {
    async find(id: string): Promise<{id: string; name: string}> {
      return {id, name: `user-${id}`};
    }
  }

  @Controller({path: "/users"})
  class UserController {

    @GET("<id>")
    @Cached("user", {key: ([id]) => id, tags: ([id]) => [`user:${id}`]})
    async find(@PathParam("id") id: string): Promise<{id: string; name: string}> {
      finds++;
      return {id, name: `user-${id}`};
    }

    @POST("<id>")
    @CacheWrite("user", {key: ([id]) => id})
    async save(@PathParam("id") id: string): Promise<{id: string; name: string}> {
      saves++;
      return {id, name: `saved-${id}`};
    }

    @DELETE("<id>")
    @CacheDrop("user", {key: ([id]) => id})
    async remove(@PathParam("id") id: string): Promise<{removed: string}> {
      drops++;
      return {removed: id};
    }
  }

  @CachingConfiguration({
    stores: {primary: {type: "memory"}},
    policies: {user: {store: "primary", ttl: 60, negativeTtl: 5}}
  })
  @RootModule({
    shared_providers: [],
    controllers: [UserController]
  })
  class Application {
  }

  let server: FakeServerApi;
  let hub: CacheHub;
  let store: MemoryCacheStore;

  beforeAll(async () => {
    server = await fakeHttpServer(Application);
    hub = server.getModuleInjector().getSharedInjector()!.get(CacheHub);
    store = hub.storeOf("primary") as MemoryCacheStore;
  });

  beforeEach(async () => {
    finds = 0;
    saves = 0;
    drops = 0;
    /**
     * One hub and one store live for the whole file, so an entry a previous test wrote would be a
     * live hit here and the handler would never run. Every test starts from an empty cache.
     */
    store.clear();
  });

  const body = (response: any): any => JSON.parse(response.getBody().toString());

  it("should answer the first request from the handler", async () => {
    const response = await server.GET("/users/42");

    expect(response.getStatusCode()).toBe(200);
    expect(body(response)).toEqual({id: "42", name: "user-42"});
    expect(finds).toBe(1);
  });

  it("should serve the second request from the cache", async () => {
    await server.GET("/users/42");
    const response = await server.GET("/users/42");

    /**
     * The point of the whole package on this transport: two requests, one handler call. resty built
     * the interceptor twice and the hub answered the second time.
     */
    expect(response.getStatusCode()).toBe(200);
    expect(body(response)).toEqual({id: "42", name: "user-42"});
    expect(finds).toBe(1);
    expect(hub.stats().hits).toBe(1);
  });

  it("should keep two ids apart across requests", async () => {
    await server.GET("/users/42");
    await server.GET("/users/43");
    await server.GET("/users/42");

    expect(finds).toBe(2);
    expect(store.size()).toBe(2);
  });

  it("should refresh the entry through @CacheWrite", async () => {
    await server.GET("/users/42");
    expect(finds).toBe(1);

    const saved = await server.POST("/users/42");

    expect(saved.getStatusCode()).toBe(200);
    expect(body(saved)).toEqual({id: "42", name: "saved-42"});
    expect(saves).toBe(1);

    /**
     * The write stored the method's own result, so the next read answers with what the database
     * stored rather than with the value the read cached earlier.
     */
    const read = await server.GET("/users/42");
    expect(body(read)).toEqual({id: "42", name: "saved-42"});
    expect(finds).toBe(1);
  });

  it("should evict the entry through @CacheDrop", async () => {
    await server.GET("/users/42");

    const removed = await server.DELETE("/users/42");

    expect(body(removed)).toEqual({removed: "42"});
    expect(drops).toBe(1);

    await server.GET("/users/42");

    /** the entry is gone, so the handler runs again */
    expect(finds).toBe(2);
  });

  it("should leave the other entries alone when one is dropped", async () => {
    await server.GET("/users/42");
    await server.GET("/users/43");

    await server.DELETE("/users/42");
    await server.GET("/users/43");

    expect(finds).toBe(2);
  });

  it("should reach the hub from a controller in a request scope", async () => {
    await server.GET("/users/42");

    /**
     * If the hub were not reachable from the request injector the interceptor would fail with an
     * undeclared policy rather than cache anything, so a hit proves the lookup chain.
     */
    expect(hub.stats().misses).toBeGreaterThanOrEqual(1);
  });
});
