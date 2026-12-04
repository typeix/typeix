import {Inject, Injectable} from "../decorators";
import {clearMetadataCache, getMetadataVersion} from "@typeix/metadata";
import {SyncInjector} from "./sync-injector";
import {verifyProvider} from "../helpers/provider";

class ServiceA {
}

class ServiceB {
}

const TOKEN_A = "TOKEN_A";

function declaredTypes(Class: Function): Array<string> {
  return (Reflect.getMetadata("design:paramtypes", Class) ?? []).map((item: any) =>
    typeof item === "function" ? item.name : String(item)
  );
}

function resolvedTokens(providers: Array<any>): Array<string> {
  return providers.map(item => {
    const token = item && typeof item === "object" && "provide" in item ? item.provide : item;
    return typeof token === "function" ? token.name : String(token);
  });
}

describe("SyncInjector.getProviders", () => {

  it("should not mutate the shared design:paramtypes array", () => {
    @Injectable()
    class Consumer {
      constructor(@Inject(TOKEN_A) public a: any, public b: ServiceB) {
      }
    }

    const before = declaredTypes(Consumer);
    const providers = SyncInjector.getProviders(verifyProvider(Consumer));

    expect(resolvedTokens(providers)).toEqual([TOKEN_A, "ServiceB"]);
    expect(declaredTypes(Consumer)).toEqual(before);
  });

  it("should keep the declared types readable by other consumers", () => {
    @Injectable()
    class Consumer {
      constructor(@Inject(TOKEN_A) public a: any, public b: ServiceB) {
      }
    }

    SyncInjector.getProviders(verifyProvider(Consumer));
    SyncInjector.getProviders(verifyProvider(Consumer));

    /** resty-ws, swagger and graphql read this array through @typeix/metadata */
    const viaMetadata = require("@typeix/metadata").getAllMetadataForTarget(Consumer)
      .find((item: any) => item.metadataKey === "design:paramtypes")?.args;
    expect(viaMetadata.map((item: any) => typeof item === "function" ? item.name : String(item)))
      .toEqual(["Object", "ServiceB"]);
  });

  it("should resolve the same class twice without corrupting the second read", () => {
    @Injectable()
    class Plain {
      constructor(public a: ServiceB) {
      }
    }
    const first = resolvedTokens(SyncInjector.getProviders(verifyProvider(Plain)));
    const second = resolvedTokens(SyncInjector.getProviders(verifyProvider(Plain)));
    expect(second).toEqual(first);
    expect(declaredTypes(Plain)).toEqual(["ServiceB"]);
  });

  it("should return an empty list for a token provider", () => {
    expect(SyncInjector.getProviders({provide: TOKEN_A} as any)).toEqual([]);
  });

  it("should return empty metadata for a token provider", () => {
    expect(SyncInjector.getAllMetadataForTarget({provide: TOKEN_A} as any)).toEqual([]);
    expect(SyncInjector.getAllMetadataForTarget({provide: TOKEN_A, useValue: 1} as any)).toEqual([]);
  });

  it("should cache the resolved providers per class", () => {
    @Injectable()
    class Cached {
      constructor(public a: ServiceB) {
      }
    }
    const first = SyncInjector.getProviders(verifyProvider(Cached));
    const second = SyncInjector.getProviders(verifyProvider(Cached));
    expect(second).toBe(first);
  });

  it("should see a decorator applied after the first resolution", () => {
    @Injectable()
    class Late {
      constructor(public a: any) {
      }
    }
    expect(declaredTypes(Late)).toEqual(["Object"]);

    const before = SyncInjector.getProviders(verifyProvider(Late));
    expect(resolvedTokens(before)).toEqual(["Object"]);

    (Inject(ServiceA) as any)(Late, undefined, 0);

    const after = SyncInjector.getProviders(verifyProvider(Late));
    expect(after).not.toBe(before);
    expect(resolvedTokens(after)).toEqual(["ServiceA"]);
  });

  it("should drop cached providers when the revision moves", () => {
    @Injectable()
    class Revisioned {
      constructor(public a: ServiceB) {
      }
    }
    const first = SyncInjector.getProviders(verifyProvider(Revisioned));
    expect(getMetadataVersion()).toBeGreaterThan(0);
    clearMetadataCache();
    const second = SyncInjector.getProviders(verifyProvider(Revisioned));
    expect(second).not.toBe(first);
    expect(resolvedTokens(second)).toEqual(resolvedTokens(first));
  });

  it("should not retain dynamic classes", () => {
    const before = process.memoryUsage().heapUsed;
    for (let index = 0; index < 5000; index++) {
      class Dynamic {
        constructor(public a: any) {
        }
      }
      SyncInjector.getProviders(verifyProvider(Dynamic));
    }
    const growth = (process.memoryUsage().heapUsed - before) / 1024 / 1024;
    expect(growth).toBeLessThan(48);
  });
});

describe("AbstractInjector child index", () => {

  it("should register a child whose parent was set by the constructor", () => {
    const parent = new SyncInjector();
    /** the constructor sets _parent without registering in the children list */
    const child = new SyncInjector(parent);
    expect(parent.hasChild(child)).toBe(false);
    parent.addChild(child);
    expect(parent.hasChild(child)).toBe(true);
    expect(parent.getChildren()).toEqual([child]);
  });

  it("should be idempotent", () => {
    const parent = new SyncInjector();
    const child = new SyncInjector();
    parent.addChild(child);
    parent.addChild(child);
    expect(parent.getChildren().length).toBe(1);
  });

  it("should refuse a second parent", () => {
    const first = new SyncInjector();
    const second = new SyncInjector();
    const child = new SyncInjector();
    first.addChild(child);
    expect(() => second.addChild(child)).toThrow(/Cannot redefine parent/);
  });

  it("should detach only a registered child and keep the rest intact", () => {
    const parent = new SyncInjector();
    const one = new SyncInjector();
    const two = new SyncInjector();
    const unregistered = new SyncInjector(parent);
    parent.addChild(one);
    parent.addChild(two);

    /** detaching an unregistered child must not splice an unrelated sibling */
    unregistered.detach();
    expect(parent.getChildren()).toEqual([one, two]);
    expect(unregistered.getParent()).toBe(undefined);

    two.detach();
    expect(parent.getChildren()).toEqual([one]);
    expect(parent.hasChild(two)).toBe(false);
    expect(one.getParent()).toBe(parent);
  });

  it("should keep the index consistent with destroy", () => {
    const parent = new SyncInjector();
    const child = new SyncInjector();
    parent.addChild(child);
    parent.destroy();
    expect(parent.getChildren()).toEqual([]);
    expect(parent.hasChild(child)).toBe(false);
  });

  /**
   * Regression guard for the quadratic addChild.
   *
   * Asserted structurally instead of by wall clock time: a timing threshold on a shared CI
   * runner is flaky, while "adding a child performs no scan of the children array" is
   * deterministic and is exactly the property that was fixed.
   */
  it("should add children without scanning the children array", () => {
    const parent = new SyncInjector();
    const children: Array<SyncInjector> = Array.from({length: 200}, () => new SyncInjector(parent));
    for (const child of children) {
      parent.addChild(child);
    }

    const indexOf = jest.spyOn(Array.prototype, "indexOf");
    try {
      const extra = new SyncInjector();
      parent.addChild(extra);
      expect(parent.hasChild(extra)).toBe(true);
      expect(parent.hasChild(children[0])).toBe(true);
      expect(indexOf).not.toHaveBeenCalled();
    } finally {
      indexOf.mockRestore();
    }
  });

  it("should keep children in registration order", () => {
    const parent = new SyncInjector();
    const children: Array<SyncInjector> = Array.from({length: 50}, () => new SyncInjector());
    for (const child of children) {
      parent.addChild(child);
    }
    expect(parent.getChildren()).toEqual(children);
  });

  it("should remove a middle child deterministically", () => {
    /**
     * Removal is O(n) on purpose: child order is observable through getChildren() and is
     * asserted above, so it must not be swapped with the last element.
     */
    const parent = new SyncInjector();
    const children: Array<SyncInjector> = Array.from({length: 5}, () => new SyncInjector());
    for (const child of children) {
      parent.addChild(child);
    }
    children[2].destroy();
    expect(parent.getChildren()).toEqual([children[0], children[1], children[3], children[4]]);
    expect(parent.hasChild(children[2])).toBe(false);
  });

  it("should handle a large children list without error", () => {
    const parent = new SyncInjector();
    const children: Array<SyncInjector> = [];
    for (let index = 0; index < 5000; index++) {
      const child = new SyncInjector(parent);
      parent.addChild(child);
      children.push(child);
    }
    expect(parent.getChildren().length).toBe(5000);
    for (const child of children) {
      child.destroy();
    }
    expect(parent.getChildren().length).toBe(0);
  });
});
