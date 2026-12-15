import {IncomingMessage} from "http";
import {Injector} from "@typeix/di";
import {Controller, GET, Inject, Injectable, Query, RootModule} from "@typeix/resty";
import type {InterceptedRequest, RequestInterceptor} from "@typeix/resty";
import {bootServer, send, settle} from "../helpers/http";
import {barrier, Barrier} from "../helpers/synchronization";
import {seededRandom} from "../helpers/random";

@Injectable()
class ChildState {
  parentId = "";
}

@Injectable()
class RequestState {
  @Inject() child: ChildState;
  id = "";
  tenant = "";
  touchedByInterceptor = false;
}

@Injectable()
class StateInterceptor implements RequestInterceptor {
  @Inject() state: RequestState;

  async invoke(request: InterceptedRequest): Promise<any> {
    this.state.touchedByInterceptor = true;
    return await request.handler();
  }
}

let stateGate: Barrier | undefined;
let failureGate: Barrier | undefined;

@Controller({path: "/isolation", providers: [ChildState, RequestState], interceptors: [StateInterceptor]})
class IsolationController {
  @Inject() state: RequestState;
  @Inject() request: IncomingMessage;

  @GET("/echo")
  async echo(@Query() query: any): Promise<object> {
    this.state.id = String(query.id);
    this.state.tenant = String(this.request.headers["x-tenant"] ?? "");
    this.state.child.parentId = this.state.id;
    if (stateGate !== undefined) {
      await stateGate.wait();
    }
    if (failureGate !== undefined) {
      await failureGate.wait();
    }
    return {
      id: this.state.id,
      tenant: this.state.tenant,
      childParentId: this.state.child.parentId,
      touchedByInterceptor: this.state.touchedByInterceptor
    };
  }

  @GET("/fail")
  async fail(@Query() query: any): Promise<object> {
    this.state.id = String(query.id);
    if (failureGate !== undefined) {
      await failureGate.wait();
    }
    throw new Error(`failed for ${this.state.id}`);
  }
}

@Injectable()
class SharedClock {
  readonly id = Symbol("clock");
}

@Controller({path: "/second", providers: [ChildState, RequestState]})
class SecondController {
  @Inject() state: RequestState;
  @Inject() clock: SharedClock;

  @GET("/clock")
  async clockId(@Query() query: any): Promise<object> {
    this.state.id = String(query.id);
    return {id: this.state.id, isSharedClock: this.clock instanceof SharedClock, clock: String(this.clock.id)};
  }
}

@RootModule({shared_providers: [SharedClock], controllers: [IsolationController, SecondController]})
class IsolationApplication {
}

function tenantFor(index: number, random: () => number): string {
  return `tenant-${index}-${Math.floor(random() * 1e6)}`;
}

describe("request isolation", () => {

  it("should keep controller-scoped state and nested dependencies isolated across 50 concurrent requests", async () => {
    const booted = await bootServer(IsolationApplication);
    const random = seededRandom(42);
    const ids = Array.from({length: 50}, (_, index) => `request-${index}-${Math.floor(random() * 1e6)}`);
    const tenants = ids.map((id, index) => `${tenantFor(index, random)}`);
    stateGate = barrier(ids.length);
    try {
      const responses = await Promise.all(ids.map((id, index) =>
        send(booted.port, {
          path: `/isolation/echo?id=${encodeURIComponent(id)}`,
          headers: {"x-tenant": tenants[index]}
        }).then(response => ({id, tenant: tenants[index], response}))
      ));
      for (const {id, tenant, response} of responses) {
        expect(response.status).toBe(200);
        expect(response.json).toEqual({
          id,
          tenant,
          childParentId: id,
          touchedByInterceptor: true
        });
      }
    } finally {
      stateGate = undefined;
      await booted.close();
    }
  });

  it("should isolate 20 concurrent users each performing multiple sequential requests", async () => {
    const booted = await bootServer(IsolationApplication);
    const random = seededRandom(4242);
    const users = Array.from({length: 20}, (_, index) => ({
      tenant: tenantFor(index, random),
      requests: Array.from({length: 3}, (__, wave) =>
        `user-${index}-wave-${wave}-${Math.floor(random() * 1e6)}`
      )
    }));
    stateGate = barrier(users.length);
    try {
      const results: Array<{tenant: string; id: string; body: any}> = [];
      for (let wave = 0; wave < 3; wave += 1) {
        if (wave === 1) {
          stateGate = undefined;
        }
        const waveResults = await Promise.all(users.map(user =>
          send(booted.port, {
            path: `/isolation/echo?id=${encodeURIComponent(user.requests[wave])}`,
            headers: {"x-tenant": user.tenant}
          }).then(response => ({tenant: user.tenant, id: user.requests[wave], body: response.json}))
        ));
        results.push(...waveResults);
      }
      expect(results.length).toBe(60);
      for (const {tenant, id, body} of results) {
        expect(body).toEqual({
          id,
          tenant,
          childParentId: id,
          touchedByInterceptor: true
        });
      }
    } finally {
      stateGate = undefined;
      await booted.close();
    }
  });

  it("should share a request-scoped provider between the interceptor and the controller of the same request", async () => {
    const booted = await bootServer(IsolationApplication);
    stateGate = undefined;
    try {
      const response = await send(booted.port, {path: "/isolation/echo?id=shared-in-request", headers: {"x-tenant": "acme"}});
      expect(response.json.touchedByInterceptor).toBe(true);
      expect(response.json.id).toBe("shared-in-request");
    } finally {
      await booted.close();
    }
  });

  it("should not leak request state into another request when one request fails", async () => {
    const booted = await bootServer(IsolationApplication);
    failureGate = barrier(2);
    try {
      const [failed, healthy] = await Promise.all([
        send(booted.port, {path: "/isolation/fail?id=broken"}),
        send(booted.port, {path: "/isolation/echo?id=healthy", headers: {"x-tenant": "other"}})
      ]);
      expect(failed.status).toBeGreaterThanOrEqual(400);
      expect(healthy.status).toBe(200);
      expect(healthy.json).toEqual({
        id: "healthy",
        tenant: "other",
        childParentId: "healthy",
        touchedByInterceptor: true
      });
    } finally {
      failureGate = undefined;
      await booted.close();
    }
  });

  it("should keep a shared provider singleton while request providers stay per request", async () => {
    const booted = await bootServer(IsolationApplication);
    try {
      const first = await send(booted.port, {path: "/second/clock?id=a", headers: {"x-tenant": "a"}});
      const second = await send(booted.port, {path: "/second/clock?id=b", headers: {"x-tenant": "b"}});
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(first.json.isSharedClock).toBe(true);
      expect(first.json.id).toBe("a");
      expect(second.json.id).toBe("b");
      expect(first.json.clock).toBe(second.json.clock);
    } finally {
      await booted.close();
    }
  });

  it("should destroy the request injector after every response, including failed ones", async () => {
    const captured: Array<Injector> = [];

    @Controller({path: "/lifecycle"})
    class LifecycleController {
      @Inject() injector!: Injector;

      @GET("/ok")
      ok(): object {
        captured.push(this.injector);
        return {ok: true};
      }

      @GET("/boom")
      boom(): object {
        captured.push(this.injector);
        throw new Error("boom");
      }
    }

    @RootModule({shared_providers: [], controllers: [LifecycleController]})
    class LifecycleApplication {
    }

    const booted = await bootServer(LifecycleApplication);
    try {
      const ok = await send(booted.port, {path: "/lifecycle/ok"});
      expect(ok.status).toBe(200);
      const boom = await send(booted.port, {path: "/lifecycle/boom"});
      expect(boom.status).toBeGreaterThanOrEqual(400);
      await settle(30);
      expect(captured.length).toBe(2);
      expect(captured[0]).not.toBe(captured[1]);
      for (const injector of captured) {
        expect(injector instanceof Injector).toBe(true);
        expect(injector.has(IncomingMessage)).toBe(false);
        expect(injector.getParent()).toBeUndefined();
      }
    } finally {
      await booted.close();
    }
  });
});
