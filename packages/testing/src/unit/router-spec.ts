import {createServer, Server} from "http";
import {Injector, Router, RouterError} from "@typeix/router";
import {closeServer, listen, send} from "../helpers/http";
import {barrier} from "../helpers/synchronization";

describe("@typeix/router directly", () => {

  async function bootRouter(): Promise<{server: Server; port: number; router: Router}> {
    const router = (await Injector.createAndResolve(Router, [])).get(Router) as Router;
    router.get("/direct", (injector: Injector, route: any) => ({
      id: route.url?.searchParams?.get("id") ?? "none",
      method: route.method
    }));
    router.get("/explode", () => {
      throw new Error("direct boom");
    });
    const server = createServer();
    router.pipe(server);
    const port = await listen(server);
    return {server, port, router};
  }

  it("should dispatch a direct route on a real HTTP server", async () => {
    const booted = await bootRouter();
    try {
      const response = await send(booted.port, {path: "/direct?id=abc"});
      expect(response.status).toBe(200);
      expect(JSON.parse(response.body)).toEqual({id: "abc", method: "GET"});
    } finally {
      await closeServer(booted.server);
    }
  });

  it("should answer 404 for an unmatched route", async () => {
    const booted = await bootRouter();
    try {
      const response = await send(booted.port, {path: "/missing"});
      expect(response.status).toBe(404);
      expect(response.body).toContain("Router.parseRequest");
    } finally {
      await closeServer(booted.server);
    }
  });

  it("should surface an unhandled handler error as 500", async () => {
    const booted = await bootRouter();
    try {
      const response = await send(booted.port, {path: "/explode"});
      expect(response.status).toBe(500);
      expect(response.body).toContain("direct boom");
    } finally {
      await closeServer(booted.server);
    }
  });

  it("should serve 20 concurrent direct requests with isolated ids", async () => {
    const booted = await bootRouter();
    const ids = Array.from({length: 20}, (_, index) => `id-${index}`);
    const gate = barrier(ids.length);
    try {
      const responses = await Promise.all(ids.map(async id => {
        await gate.wait();
        return {id, response: await send(booted.port, {path: `/direct?id=${id}`})};
      }));
      for (const {id, response} of responses) {
        expect(response.status).toBe(200);
        expect(JSON.parse(response.body).id).toBe(id);
      }
    } finally {
      await closeServer(booted.server);
    }
  });

  it("should expose RouterError codes", () => {
    const error = RouterError.from(new Error("boom"), 500);
    expect(error.getCode()).toBe(500);
    expect(error.getMessage()).toBe("boom");
    const original = new RouterError("not found", 404);
    expect(RouterError.from(original, 500)).toBe(original);
  });
});
