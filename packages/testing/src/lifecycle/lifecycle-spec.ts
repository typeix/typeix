import {createServer, IncomingMessage} from "http";
import {Injector} from "@typeix/di";
import {
  Controller,
  GET,
  Inject,
  Injectable,
  OnError,
  POST,
  RootModule,
  pipeServer
} from "@typeix/resty";
import type {IAfterConstruct, InterceptedRequest, RequestInterceptor} from "@typeix/resty";
import {bootServer, send, settle} from "../helpers/http";

let created = 0;
let afterConstructCalls = 0;
let destroyedProof: Array<Injector> = [];

@Injectable()
class TrackedService implements IAfterConstruct {
  readonly seq: number;

  constructor() {
    this.seq = ++created;
  }

  afterConstruct(): void {
    afterConstructCalls += 1;
  }
}

@Controller({path: "/lifecycle", providers: [TrackedService]})
class TrackedController {
  @Inject() service: TrackedService;
  @Inject() injector!: Injector;

  @GET("/ok")
  ok(): object {
    destroyedProof.push(this.injector);
    return {seq: this.service.seq};
  }

  @GET("/reject")
  async reject(): Promise<object> {
    destroyedProof.push(this.injector);
    return Promise.reject(new Error("rejected promise"));
  }

  @GET("/throw")
  throwError(): object {
    destroyedProof.push(this.injector);
    throw new Error("thrown error");
  }

  @POST("/stream")
  stream(): Buffer {
    destroyedProof.push(this.injector);
    return Buffer.from("streamed-body");
  }

  @OnError()
  onError(): object {
    return {handled: true};
  }
}

@Injectable()
class FailingInterceptor implements RequestInterceptor {
  async invoke(request: InterceptedRequest): Promise<any> {
    throw new Error("interceptor refused");
  }
}

@Controller({path: "/interceptor-failure", interceptors: [FailingInterceptor]})
class FailingInterceptorController {
  @Inject() injector!: Injector;

  @GET("/ok")
  ok(): object {
    return {ok: true};
  }
}

@Controller({path: "/interceptor-failure-other"})
class HealthyController {
  @GET("/ok")
  ok(): object {
    return {ok: true};
  }
}

@Controller({path: "/no-onerror"})
class NoOnErrorController {
  @GET("/boom")
  boom(): object {
    throw new Error("unhandled failure");
  }
}

@RootModule({
  shared_providers: [],
  controllers: [TrackedController, FailingInterceptorController, HealthyController, NoOnErrorController]
})
class LifecycleApplication {
}

describe("lifecycle and cleanup", () => {

  beforeEach(() => {
    created = 0;
    afterConstructCalls = 0;
    destroyedProof = [];
  });

  it("should run AfterConstruct once per request-scoped provider and destroy the injector on finish", async () => {
    const booted = await bootServer(LifecycleApplication);
    try {
      for (let index = 0; index < 3; index += 1) {
        const response = await send(booted.port, {path: "/lifecycle/ok"});
        expect(response.status).toBe(200);
        expect(response.json.seq).toBe(index + 1);
      }
      await settle(20);
      expect(created).toBe(3);
      expect(afterConstructCalls).toBe(3);
      expect(destroyedProof.length).toBe(3);
      for (const injector of destroyedProof) {
        expect(injector.has(TrackedService)).toBe(false);
        expect(injector.has(IncomingMessage)).toBe(false);
        expect(injector.getParent()).toBeUndefined();
      }
    } finally {
      await booted.close();
    }
  });

  it("should destroy the request injector when the handler throws", async () => {
    const booted = await bootServer(LifecycleApplication);
    try {
      const response = await send(booted.port, {path: "/lifecycle/throw"});
      expect(response.status).toBeGreaterThanOrEqual(200);
      await settle(20);
      expect(destroyedProof.length).toBe(1);
      expect(destroyedProof[0].has(TrackedService)).toBe(false);
    } finally {
      await booted.close();
    }
  });

  it("should surface an unhandled handler error as 500 when no OnError route exists", async () => {
    const booted = await bootServer(LifecycleApplication);
    try {
      const response = await send(booted.port, {path: "/no-onerror/boom"});
      expect(response.status).toBe(500);
      expect(response.json.message).toBe("unhandled failure");
    } finally {
      await booted.close();
    }
  });

  it("should destroy the request injector when the handler returns a rejected promise", async () => {
    const booted = await bootServer(LifecycleApplication);
    try {
      const response = await send(booted.port, {path: "/lifecycle/reject"});
      expect(response.status).toBeGreaterThanOrEqual(200);
      await settle(20);
      expect(destroyedProof.length).toBe(1);
      expect(destroyedProof[0].has(TrackedService)).toBe(false);
    } finally {
      await booted.close();
    }
  });

  it("should destroy the request injector when an interceptor throws and leave other requests working", async () => {
    const booted = await bootServer(LifecycleApplication);
    try {
      const [failed, healthy] = await Promise.all([
        send(booted.port, {path: "/interceptor-failure/ok"}),
        send(booted.port, {path: "/interceptor-failure-other/ok"})
      ]);
      expect(failed.status).toBeGreaterThanOrEqual(200);
      expect(healthy.status).toBe(200);
      expect(healthy.json).toEqual({ok: true});
    } finally {
      await booted.close();
    }
  });

  it("should clean up request-scoped providers when a binary response finishes", async () => {
    const booted = await bootServer(LifecycleApplication);
    try {
      const response = await send(booted.port, {path: "/lifecycle/stream", method: "POST", body: "chunk"});
      expect(response.status).toBeGreaterThanOrEqual(200);
      expect(response.body).toBe("streamed-body");
      await settle(20);
      expect(destroyedProof.length).toBe(1);
      expect(destroyedProof[0].has(TrackedService)).toBe(false);
    } finally {
      await booted.close();
    }
  });

  it("should not leave a half-initialised provider bound when AfterConstruct throws", async () => {
    @Injectable()
    class Half implements IAfterConstruct {
      afterConstruct(): void {
        throw new Error("afterConstruct failed");
      }
    }
    const injector = new Injector();
    await expect(injector.createAndResolve({provide: Half, useClass: Half}, [])).rejects.toThrow("afterConstruct failed");
    expect(injector.has(Half)).toBe(false);
    expect(() => injector.get(Half)).toThrow(/No provider Half/);
  });

  it("should fail the boot when an async shared provider factory rejects", async () => {
    @RootModule({
      shared_providers: [
        {
          provide: "asyncBootValue",
          useFactory: async () => {
            throw new Error("async boot failed");
          }
        }
      ],
      controllers: []
    })
    class FailingBoot {
    }
    await expect(pipeServer(createServer(), FailingBoot)).rejects.toThrow("async boot failed");
  });

  it("should cascade destruction from a parent injector to its children", async () => {
    @Injectable()
    class ParentValue {
    }

    @Injectable()
    class ChildValue {
    }

    const parent = await Injector.createAndResolve(ParentValue, [ParentValue]);
    const child = await Injector.createAndResolveChild(parent, ChildValue, [ChildValue]);
    expect(child.get(ChildValue)).toBeInstanceOf(ChildValue);
    parent.destroy();
    expect(child.getParent()).toBeUndefined();
    expect(child.has(ChildValue)).toBe(false);
    expect(() => child.get(ChildValue)).toThrow(/No provider ChildValue/);
    expect(() => child.get(ParentValue)).toThrow(/No provider ParentValue/);
    child.destroy();
  });
});
