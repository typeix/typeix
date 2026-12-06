import {
  clearMetadataCache,
  createClassDecorator,
  createMethodDecorator,
  createPropertyDecorator,
  defineMetadata,
  deleteMetadata,
  getAllMetadataForTarget,
  getMetadataForTarget,
  getMetadataVersion,
  hasMetadata
} from "./metadata";

function Model() {
  return createClassDecorator(Model, {});
}

function Prop() {
  return createPropertyDecorator(Prop, {});
}

function Route() {
  return createMethodDecorator(Route, {});
}

function Twice1() {
  return createMethodDecorator(Twice1, {});
}

function describeRecords(records: Array<any>): Array<string> {
  return records.map(item => `${String(item.propertyKey)}:${item.metadataKey.split(":")[2] ?? item.metadataKey}`);
}

class ProbeBase {
  @Prop() value: string;

  @Route() run(): void {
    return undefined;
  }
}

Model()(ProbeBase);

class ChildProbe extends ProbeBase {
  @Prop() extra: string;
}

Model()(ChildProbe);

describe("metadata cache", () => {

  it("should bump the revision when metadata is written", () => {
    const before = getMetadataVersion();
    defineMetadata("@typeix:test:bump", {args: {}}, class BumpTarget {
    });
    expect(getMetadataVersion()).toBeGreaterThan(before);
  });

  it("should bump the revision when decorators are applied", () => {
    const before = getMetadataVersion();
    class Decorated {
      @Prop() value: string;
    }
    Model()(Decorated);
    expect(getMetadataVersion()).toBeGreaterThan(before);
  });

  it("should bump the revision when metadata is deleted", () => {
    class Target {
    }
    defineMetadata("@typeix:test:delete", {args: {}}, Target);
    const before = getMetadataVersion();
    expect(deleteMetadata("@typeix:test:delete", Target)).toBe(true);
    expect(getMetadataVersion()).toBeGreaterThan(before);
  });

  it("should not bump the revision when nothing was deleted", () => {
    class Target {
    }
    const before = getMetadataVersion();
    expect(deleteMetadata("@typeix:test:missing", Target)).toBe(false);
    expect(getMetadataVersion()).toBe(before);
  });

  it("should bump the revision on an explicit clear", () => {
    const before = getMetadataVersion();
    clearMetadataCache();
    expect(getMetadataVersion()).toBeGreaterThan(before);
  });

  it("should serve a stale scan as fresh after a late decoration", () => {
    class Late {
      @Prop() first: string;

      run(): void {
        return undefined;
      }
    }
    Model()(Late);

    const countRoutes = (records: Array<any>) => records.filter(item => item.decorator === Route).length;
    expect(countRoutes(getAllMetadataForTarget(Late))).toBe(0);

    /** the method key already exists as an own prototype key, so it is discoverable */
    (Route() as any)(Late.prototype, "run", Object.getOwnPropertyDescriptor(Late.prototype, "run"));

    expect(countRoutes(getAllMetadataForTarget(Late))).toBe(1);
  });

  it("should discover a key decorated after the first scan", () => {
    /**
     * Decorator keys are remembered when the decorator runs, so discovery does not depend on
     * the key existing as an own prototype property. A property declaration without an
     * initializer compiles to nothing, and decoration has to be observable anyway.
     */
    class Ghost {
      @Prop() real: string;
    }
    Model()(Ghost);
    expect(getAllMetadataForTarget(Ghost).length).toBeGreaterThan(0);
    expect(getAllMetadataForTarget(Ghost).filter(item => item.propertyKey === "ghost").length).toBe(0);

    Prop()(Ghost.prototype, "ghost");

    const ghost = getAllMetadataForTarget(Ghost).filter(item => item.propertyKey === "ghost");
    expect(ghost.length).toBe(1);
    expect(ghost[0].decorator).toBe(Prop);
  });

  it("should return a copy so a caller cannot corrupt the cache", () => {
    class Copy {
      @Prop() value: string;
    }
    Model()(Copy);

    const first = getAllMetadataForTarget(Copy);
    const size = first.length;
    first.length = 0;

    expect(getAllMetadataForTarget(Copy).length).toBe(size);
  });

  it("should be stable across repeated scans", () => {
    class Stable {
      @Prop() a: string;
      @Route() run(): void {
        return undefined;
      }
    }
    Model()(Stable);

    const first = describeRecords(getAllMetadataForTarget(Stable));
    const second = describeRecords(getAllMetadataForTarget(Stable));
    expect(second).toEqual(first);
  });

  it("should never walk the framework prototypes", () => {
    class Probe {
      @Prop() value: string;
      @Route() run(): void {
        return undefined;
      }
    }
    Model()(Probe);

    const real = Reflect.getMetadataKeys;
    const touched: Array<any> = [];
    (Reflect as any).getMetadataKeys = function (target: any, key?: any) {
      touched.push(target);
      return real.call(Reflect, target, key);
    };
    try {
      getAllMetadataForTarget(Probe);
      getAllMetadataForTarget(ChildProbe);
    } finally {
      (Reflect as any).getMetadataKeys = real;
    }

    expect(touched.indexOf(Function.prototype)).toBe(-1);
    expect(touched.indexOf(Object.prototype)).toBe(-1);
    expect(touched.length).toBeGreaterThan(0);
  });

  it("should keep inherited metadata with the derived value winning", () => {
    const records = getAllMetadataForTarget(ChildProbe);
    const inherited = records.filter(item => item.propertyKey === "value" && item.metadataKey === "design:type");
    expect(inherited.length).toBe(1);
    expect(inherited[0].args).toBe(String);
  });

  it("should keep every record of a decorator applied twice", () => {
    class Twice {
      @Twice1()
      @Twice1()
      run(): void {
        return undefined;
      }
    }
    Model()(Twice);
    const applied = getAllMetadataForTarget(Twice).filter(item =>
      item.propertyKey === "run" && item.decorator === Twice1
    );
    expect(applied.length).toBe(2);
  });

  it("should keep the constructor record first", () => {
    const records = getAllMetadataForTarget(ChildProbe);
    expect(records[0].propertyKey).toBe("constructor");
    expect(hasMetadata("@typeix:test:never", ChildProbe)).toBe(false);
  });
});

describe("undefined metadata records", () => {

  it("should not put an undefined record into the list", () => {
    /**
     * `defineMetadata(key, undefined, target)` is how a decorator says "nothing here". Returning an
     * `undefined` entry makes every consumer dereference a missing item - the injector reads
     * `item.metadataKey` and throws - so it is filtered out.
     */
    class Target {
    }
    defineMetadata("@typeix:probe:optional", undefined, Target);
    const records: Array<any> = getAllMetadataForTarget(Target);
    expect(records.every(item => item !== undefined)).toBe(true);
    expect(records).toHaveLength(0);
  });

  it("should keep a real record next to an undefined one", () => {
    /**
     * A raw key with an `undefined` value is the shape that broke boot: plain keys are returned
     * as-is rather than wrapped, so the list contained a bare `undefined`. A decorator record on the
     * same class has to stay discoverable.
     */
    @Model()
    class Target {
    }
    defineMetadata("@typeix:probe:optional", undefined, Target);
    const records: Array<any> = getAllMetadataForTarget(Target);
    expect(records.every(item => item !== undefined)).toBe(true);
    expect(records.map(item => item.decorator)).toEqual([Model]);
  });

  it("should filter the per target lookup the same way", () => {
    class Target {
    }
    defineMetadata("@typeix:probe:optional", undefined, Target);
    expect(getMetadataForTarget(Target).every(item => item !== undefined)).toBe(true);
  });

  it("should still resolve a decorated class after an undefined entry", () => {
    /** the injector walks this list, so an undefined entry broke boot entirely */
    @Model()
    class Decorated {
    }
    defineMetadata("@typeix:probe:optional", undefined, Decorated);
    const records: Array<any> = getAllMetadataForTarget(Decorated);
    expect(records.every(item => item !== undefined)).toBe(true);
    expect(records.some(item => item.decorator === Model)).toBe(true);
  });
});
