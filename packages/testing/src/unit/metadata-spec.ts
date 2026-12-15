import {
  clearMetadataCache,
  createClassDecorator,
  createMethodDecorator,
  createPropertyDecorator,
  defineMetadata,
  getAllMetadataForTarget,
  getClassMetadata,
  getMetadata,
  getMetadataVersion,
  hasDecorator,
  TS_TYPE
} from "@typeix/metadata";

describe("metadata and decorator system", () => {

  it("should register and read decorator metadata", () => {
    const Marked = () => createClassDecorator(Marked, {kind: "marker"});

    @Marked()
    class Sample {
    }

    expect(hasDecorator(Marked, Sample)).toBe(true);
    expect(getClassMetadata(Marked, Sample).args).toEqual({kind: "marker"});
  });

  it("should read metadata placed through defineMetadata", () => {
    class Plain {
    }
    defineMetadata("custom:key", {value: 1}, Plain);
    expect(getMetadata("custom:key", Plain)).toEqual({value: 1});
  });

  it("should inherit base metadata and let a subclass override the same key", () => {
    const Tag = () => createPropertyDecorator(Tag, {source: "decorator"});
    const tagDecorator = Tag();

    class Base {
      @tagDecorator
      value: string;
    }

    class Child extends Base {
    }

    const baseRecord = getAllMetadataForTarget(Base).find(item => item.decorator === Tag && item.propertyKey === "value");
    const childRecords = getAllMetadataForTarget(Child).filter(item => item.decorator === Tag && item.propertyKey === "value");
    expect(baseRecord).toBeDefined();
    expect(childRecords.length).toBe(1);
    expect(childRecords[0].args).toEqual({source: "decorator"});

    /** a subclass re-declaring the property with its own decorator keeps its own record */
    const Override = () => createPropertyDecorator(Override, {source: "override"});
    const overrideDecorator = Override();
    class Overriding extends Base {
      @overrideDecorator
      value: string;
    }

    const records = getAllMetadataForTarget(Overriding);
    expect(records.find(item => item.decorator === Override)?.args).toEqual({source: "override"});
    /** a different decorator is a different metadata key, so the base record is still inherited */
    expect(records.find(item => item.decorator === Tag && item.propertyKey === "value")).toBeDefined();

    /** re-applying the same decorator on the subclass shadows the base record */
    class Shadowing extends Base {
      @tagDecorator
      value: string;
    }
    const shadowed = getAllMetadataForTarget(Shadowing).filter(item => item.decorator === Tag && item.propertyKey === "value");
    expect(shadowed.length).toBe(1);
  });

  it("should append repeated method decorators into a list", () => {
    const Step = () => createMethodDecorator(Step, {step: true});

    class WithSteps {
      @Step()
      @Step()
      run(): void {
        /** noop */
      }
    }

    const records = getAllMetadataForTarget(WithSteps).filter(item => item.decorator === Step);
    expect(records.length).toBe(2);
  });

  it("should bump the metadata revision on every write and expose a fresh cached scan", () => {
    const Late = () => createClassDecorator(Late, {late: true});
    const lateDecorator = Late();

    class Target {
    }

    const before = getAllMetadataForTarget(Target);
    expect(before.find(item => item.decorator === Late)).toBeUndefined();

    const versionBefore = getMetadataVersion();
    lateDecorator(Target);
    expect(getMetadataVersion()).toBeGreaterThan(versionBefore);

    const after = getAllMetadataForTarget(Target);
    expect(after.find(item => item.decorator === Late)).toBeDefined();

    /** a cached scan returns a copy, so a caller cannot corrupt the cache */
    const copy = getAllMetadataForTarget(Target);
    copy.push({metadataKey: "mutated", args: {}} as any);
    expect(getAllMetadataForTarget(Target).find(item => item.metadataKey === "mutated")).toBeUndefined();
  });

  it("should invalidate the cache on clearMetadataCache", () => {
    class Cached {
    }
    getAllMetadataForTarget(Cached);
    const version = getMetadataVersion();
    clearMetadataCache();
    expect(getMetadataVersion()).toBe(version + 1);
  });

  it("should store an undefined metadata value as a record with an undefined args", () => {
    class Target {
    }
    defineMetadata("custom:undefined", undefined, Target);
    const record = getAllMetadataForTarget(Target).find(item => item.metadataKey === "custom:undefined");
    expect(record).toBeDefined();
    expect(record?.args).toBeUndefined();
  });

  it("should refuse overriding Typescript metadata keys", () => {
    class Target {
    }
    expect(() => defineMetadata(TS_TYPE, Function, Target, "prop")).toThrow(
      `You can't override typescript metadata: ${TS_TYPE}, design:paramtypes, design:returntype`
    );
  });

  it("should return consistent results for repeated concurrent scans", async () => {
    const Marked = () => createClassDecorator(Marked, {id: "concurrent"});

    @Marked()
    class Subject {
    }

    const scans = await Promise.all(Array.from({length: 50}, () => Promise.resolve(getAllMetadataForTarget(Subject))));
    for (const scan of scans) {
      expect(scan.some(item => item.decorator === Marked)).toBe(true);
    }
  });
});
