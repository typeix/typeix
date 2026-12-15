import {Inject, Injectable} from "@typeix/di";
import {Controller, DELETE, GET, POST, PathParam, RootModule} from "@typeix/resty";
import {
  CacheHub,
  CacheWrite,
  CacheDrop,
  Cached,
  CachingConfiguration,
  MemoryCacheStore
} from "@typeix/resty-caching";
import {bootServer, send} from "../helpers/http";
import {barrier} from "../helpers/synchronization";

let finds = 0;
let saves = 0;
let drops = 0;
let serviceFinds = 0;

@Injectable()
class UserService {
  @Cached("service", {key: ([id]) => id, tags: ([id]) => [`service-user:${id}`]})
  async describe(id: string): Promise<{id: string; source: string}> {
    serviceFinds += 1;
    return {id, source: "database"};
  }
}

@Controller({path: "/cache", providers: [UserService]})
class CacheController {
  @Inject() service: UserService;

  @GET("<id>")
  @Cached("user", {key: ([id]) => id, tags: ([id]) => [`user:${id}`]})
  async find(@PathParam("id") id: string): Promise<{id: string; name: string}> {
    finds += 1;
    return {id, name: `user-${id}`};
  }

  @POST("<id>")
  @CacheWrite("user", {key: ([id]) => id})
  async save(@PathParam("id") id: string): Promise<{id: string; name: string}> {
    saves += 1;
    return {id, name: `saved-${id}`};
  }

  @DELETE("<id>")
  @CacheDrop("user", {key: ([id]) => id})
  async remove(@PathParam("id") id: string): Promise<{removed: string}> {
    drops += 1;
    return {removed: id};
  }
}

@Controller({path: "/cache-service", providers: [UserService]})
class CacheServiceController {
  @Inject() service: UserService;

  @GET("<id>")
  async describeService(@PathParam("id") id: string): Promise<object> {
    return await this.service.describe(id);
  }
}

@CachingConfiguration({
  stores: {primary: {type: "memory"}},
  policies: {
    user: {store: "primary", ttl: 60, negativeTtl: 5},
    service: {store: "primary", ttl: 60}
  }
})
@RootModule({shared_providers: [], controllers: [CacheController, CacheServiceController]})
class CachingApplication {
}

function hubOf(booted: Awaited<ReturnType<typeof bootServer>>): CacheHub {
  return booted.moduleInjector.getSharedInjector()!.get(CacheHub);
}

describe("caching transport over a real server", () => {

  let booted: Awaited<ReturnType<typeof bootServer>>;
  let hub: CacheHub;

  beforeEach(async () => {
    finds = 0;
    saves = 0;
    drops = 0;
    serviceFinds = 0;
    booted = await bootServer(CachingApplication);
    hub = hubOf(booted);
    (hub.storeOf("primary") as MemoryCacheStore).clear();
  });

  afterEach(async () => {
    await booted.close();
  });

  it("should serve the first read from the handler and the second from the cache", async () => {
    const first = await send(booted.port, {path: "/cache/42"});
    expect(first.status).toBe(200);
    expect(first.json).toEqual({id: "42", name: "user-42"});
    expect(finds).toBe(1);

    const second = await send(booted.port, {path: "/cache/42"});
    expect(second.status).toBe(200);
    expect(second.json).toEqual({id: "42", name: "user-42"});
    expect(finds).toBe(1);
  });

  it("should keep 20 concurrent reads for distinct ids isolated and each cached once", async () => {
    const ids = Array.from({length: 20}, (_, index) => `id-${index}`);
    const gate = barrier(ids.length);
    const responses = await Promise.all(ids.map(async id => {
      await gate.wait();
      return {id, response: await send(booted.port, {path: `/cache/${id}`})};
    }));
    for (const {id, response} of responses) {
      expect(response.status).toBe(200);
      expect(response.json).toEqual({id, name: `user-${id}`});
    }
    expect(finds).toBe(20);
    expect((hub.storeOf("primary") as MemoryCacheStore).size()).toBe(20);

    const again = await send(booted.port, {path: "/cache/id-7"});
    expect(again.json).toEqual({id: "id-7", name: "user-id-7"});
    expect(finds).toBe(20);
  });

  it("should run the handler once for 20 concurrent reads of the same key", async () => {
    const count = 20;
    const gate = barrier(count);
    const responses = await Promise.all(Array.from({length: count}, async () => {
      await gate.wait();
      return await send(booted.port, {path: "/cache/shared"});
    }));
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.json).toEqual({id: "shared", name: "user-shared"});
    }
    expect(finds).toBe(1);
  });

  it("should refresh the entry through @CacheWrite and evict it through @CacheDrop", async () => {
    await send(booted.port, {path: "/cache/42"});
    expect(finds).toBe(1);

    const saved = await send(booted.port, {path: "/cache/42", method: "POST"});
    expect(saved.status).toBe(200);
    expect(saved.json).toEqual({id: "42", name: "saved-42"});
    expect(saves).toBe(1);

    const read = await send(booted.port, {path: "/cache/42"});
    expect(read.json).toEqual({id: "42", name: "saved-42"});
    expect(finds).toBe(1);

    const removed = await send(booted.port, {path: "/cache/42", method: "DELETE"});
    expect(removed.status).toBe(200);
    expect(removed.json).toEqual({removed: "42"});
    expect(drops).toBe(1);

    const afterDrop = await send(booted.port, {path: "/cache/42"});
    expect(afterDrop.json).toEqual({id: "42", name: "user-42"});
    expect(finds).toBe(2);
  });

  it("should cache a provider method independently of the transport", async () => {
    const first = await send(booted.port, {path: "/cache-service/u1"});
    const second = await send(booted.port, {path: "/cache-service/u1"});
    expect(first.json).toEqual({id: "u1", source: "database"});
    expect(second.json).toEqual({id: "u1", source: "database"});
    expect(serviceFinds).toBe(1);
  });

  it("should isolate 20 concurrent service-cache reads for distinct ids", async () => {
    const ids = Array.from({length: 20}, (_, index) => `svc-${index}`);
    const gate = barrier(ids.length);
    const responses = await Promise.all(ids.map(async id => {
      await gate.wait();
      return {id, response: await send(booted.port, {path: `/cache-service/${id}`})};
    }));
    for (const {id, response} of responses) {
      expect(response.json).toEqual({id, source: "database"});
    }
    expect(serviceFinds).toBe(20);
  });
});
