import {defineMetadata, clearMetadataCache} from "@typeix/metadata";
import {SyncInjector} from "./sync-injector";
import {verifyProvider} from "../helpers/provider";

const LATE_KEY = "@typeix:method:LateDecorator:0000";

class Target {
  doWork(): void {
    return undefined;
  }
}

function countLate(): number {
  return SyncInjector.getAllMetadataForTarget(verifyProvider(Target))
    .filter(item => item.metadataKey === LATE_KEY).length;
}

describe("SyncInjector metadata cache", () => {

  it("should cache repeated reads of the same class", () => {
    const first = SyncInjector.getAllMetadataForTarget(verifyProvider(Target));
    const second = SyncInjector.getAllMetadataForTarget(verifyProvider(Target));
    expect(second).toBe(first);
  });

  it("should see a decorator applied after the first scan", () => {
    expect(countLate()).toBe(0);

    /** doWork is an own prototype key, so the late metadata is discoverable */
    defineMetadata(LATE_KEY, {
      args: {},
      metadataKey: LATE_KEY,
      propertyKey: "doWork",
      type: "method"
    }, Target.prototype, "doWork");

    expect(countLate()).toBe(1);
  });

  it("should drop cached records when the metadata revision moves", () => {
    expect(countLate()).toBe(1);
    clearMetadataCache();
    expect(countLate()).toBe(1);
  });

  it("should not leak dynamic classes", () => {
    const before = process.memoryUsage().heapUsed;
    for (let index = 0; index < 5000; index++) {
      class Dynamic {
        value: string;
      }
      SyncInjector.getAllMetadataForTarget(verifyProvider(Dynamic));
    }
    const growth = (process.memoryUsage().heapUsed - before) / 1024 / 1024;
    /** a strong Map keyed by class retains every one of them, a WeakMap does not */
    expect(growth).toBeLessThan(48);
  });
});
