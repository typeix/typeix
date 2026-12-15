import {Inject, Injectable, Injector} from "@typeix/di";
import {barrier, deferred} from "../helpers/synchronization";

describe("dependency injection fundamentals", () => {

  it("should resolve class, factory, value and async providers with nested dependencies", async () => {
    @Injectable()
    class Repository {
      readonly id = "repo";
    }

    @Injectable()
    class Service {
      @Inject() repository: Repository;
    }

    const injector = await Injector.createAndResolve(Service, [
      Repository,
      {provide: "configured", useValue: {name: "app"}},
      {provide: "built", useFactory: (repo: Repository) => ({repo}), providers: [Repository]},
      {provide: "asyncValue", useFactory: async () => "resolved"}
    ]);

    const service = injector.get(Service);
    expect(service.repository).toBeInstanceOf(Repository);
    expect(injector.get(Repository)).toBe(service.repository);
    expect(injector.get("configured")).toEqual({name: "app"});
    expect(injector.get("built").repo).toBe(service.repository);
    expect(injector.get("asyncValue")).toBe("resolved");
  });

  it("should cache providers per injector and isolate sibling child injectors", async () => {
    @Injectable()
    class Settings {
      readonly owner = "root";
    }

    @Injectable()
    class ScopedState {
      @Inject(Settings) settings: Settings;
      value = "";
    }

    const parent = await Injector.createAndResolve(Settings, [Settings]);
    expect(parent.get(Settings)).toBe(parent.get(Settings));

    const first = await Injector.createAndResolveChild(parent, ScopedState, []);
    const second = await Injector.createAndResolveChild(parent, ScopedState, []);
    expect(first.get(ScopedState)).toBe(first.get(ScopedState));

    first.get(ScopedState).value = "first";
    second.get(ScopedState).value = "second";

    expect(first.get(ScopedState)).not.toBe(second.get(ScopedState));
    expect(first.get(ScopedState).value).toBe("first");
    expect(second.get(ScopedState).value).toBe("second");
    expect(first.get(ScopedState).settings).toBe(parent.get(Settings));

    first.destroy();
    expect(second.get(ScopedState).value).toBe("second");
    expect(parent.get(Settings)).toBeInstanceOf(Settings);
    second.destroy();
    parent.destroy();
  });

  it("should resolve parent providers through a child and let the child shadow them", async () => {
    const parent = new Injector();
    parent.set("token", "parent");
    parent.set("parentOnly", "visible");

    const child = new Injector(parent);
    parent.addChild(child);
    child.set("token", "child");

    expect(child.get("token")).toBe("child");
    expect(child.get("parentOnly")).toBe("visible");
    expect(parent.get("token")).toBe("parent");

    child.destroy();
    expect(parent.get("token")).toBe("parent");
    expect(parent.get("parentOnly")).toBe("visible");
    parent.destroy();
  });

  it("should throw when a provider is missing", async () => {
    const injector = await Injector.createAndResolve({provide: "a", useValue: 1}, []);
    expect(() => injector.get("missing")).toThrow("No provider missing");
  });

  it("should refuse to redefine an immutable key and allow mutable keys", () => {
    const injector = new Injector(undefined, ["mutable"]);
    injector.set("fixed", 1);
    expect(() => injector.set("fixed", 2)).toThrow("fixed is already defined in injector");
    injector.set("mutable", 1);
    injector.set("mutable", 2);
    expect(injector.get("mutable")).toBe(2);
  });

  it("should prefer an explicit provider list over the target provider", async () => {
    const injector = await Injector.createAndResolve(
      {provide: "x", useValue: "target"},
      [{provide: "x", useValue: "explicit"}]
    );
    expect(injector.get("x")).toBe("explicit");
  });

  it("should fail a circular property dependency with a missing provider error", async () => {
    @Injectable()
    class A {
      @Inject("B") b: any;
    }

    @Injectable()
    class B {
      @Inject("A") a: any;
    }

    await expect(Injector.createAndResolve(
      {provide: "A", useClass: A},
      [{provide: "B", useClass: B}]
    )).rejects.toThrow(/No provider [AB] on class [AB]/);
  });

  it("should construct a singleton factory once when resolved concurrently", async () => {
    const gate = deferred<void>();
    let calls = 0;

    @Injectable()
    class Singleton {
      readonly id: number;
      constructor() {
        this.id = ++calls;
      }
    }

    const injector = new Injector();
    const ready = barrier(2);
    const resolveOnce = async () => {
      await ready.wait();
      return injector.createAndResolve({provide: Singleton, useClass: Singleton}, []);
    };
    /**
     * Two concurrent createAndResolve calls do not share an in flight promise; the injector only
     * caches after construction. This pins the actual semantics.
     */
    const results = await Promise.all([resolveOnce(), resolveOnce()]);
    expect(results[0]).toBe(results[1]);
    expect(calls).toBe(1);
    gate.resolve();
  });

  it("should retry a failed async provider factory on the next resolve", async () => {
    let attempts = 0;
    const provider = {
      provide: "flaky",
      useFactory: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("first attempt fails");
        }
        return "ok";
      }
    };
    const injector = new Injector();
    await expect(injector.createAndResolve(provider, [])).rejects.toThrow("first attempt fails");
    expect(injector.has("flaky")).toBe(false);
    await expect(injector.createAndResolve(provider, [])).resolves.toBe("ok");
    expect(injector.get("flaky")).toBe("ok");
    expect(attempts).toBe(2);
  });

  it("should run async factories before resolving dependents", async () => {
    const injector = await Injector.createAndResolve(
      {
        provide: "consumer",
        useFactory: (value: string) => `got:${value}`,
        providers: [{provide: "source", useFactory: async () => "async-value"}]
      },
      []
    );
    expect(injector.get("consumer")).toBe("got:async-value");
  });

  it("should keep an injector usable after destroying one sibling child", async () => {
    @Injectable()
    class Shared {
      readonly id = "shared";
    }

    const parent = await Injector.createAndResolve(Shared, [Shared]);
    const first = await Injector.createAndResolveChild(parent, {provide: "scope", useValue: "a"}, []);
    const second = await Injector.createAndResolveChild(parent, {provide: "scope", useValue: "b"}, []);

    first.destroy();

    expect(second.get("scope")).toBe("b");
    expect(second.get(Shared)).toBe(parent.get(Shared));
    expect(parent.get(Shared).id).toBe("shared");
    expect(() => first.get("scope")).toThrow("No provider scope");
    second.destroy();
    parent.destroy();
  });

  it("should be idempotent on repeated destroy", async () => {
    @Injectable()
    class Foo {
    }

    const injector = await Injector.createAndResolve(Foo, [Foo]);
    injector.destroy();
    injector.destroy();
    expect(() => injector.get(Foo)).toThrow(/No provider Foo/);
  });
});
