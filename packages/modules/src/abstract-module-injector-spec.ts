import {Injectable, verifyProvider} from "@typeix/di";
import {Module} from "./module";
import {ModuleInjector} from "./injector";

describe("AbstractModuleInjector", () => {

  @Injectable()
  class SharedService {
  }

  @Module({providers: [SharedService], exports: [SharedService]})
  class FeatureModule {
  }

  @Module({imports: [FeatureModule], providers: []})
  class AppModule {
  }

  describe("remove", () => {
    it("should return false for a module that was never registered", () => {
      const injector = ModuleInjector.Sync.createAndResolve(AppModule, []);
      class NeverRegistered {
      }
      expect(() => injector.remove(NeverRegistered)).not.toThrow();
      expect(injector.remove(NeverRegistered)).toBe(false);
    });

    it("should remove a registered module", () => {
      const injector = ModuleInjector.Sync.createAndResolve(AppModule, []);
      expect(injector.has(FeatureModule)).toBe(true);
      expect(injector.remove(FeatureModule)).toBe(true);
      expect(injector.has(FeatureModule)).toBe(false);
      expect(injector.getInjector(FeatureModule)).toBeUndefined();
    });
  });

  describe("getAllMetadata", () => {
    it("should return the metadata of every initialized module", () => {
      const injector = ModuleInjector.Sync.createAndResolve(AppModule, []);
      const metadata = injector.getAllMetadata();
      expect(Array.from(metadata.keys())).toEqual([FeatureModule, AppModule]);
    });

    it("should not expose the internal map", () => {
      const injector = ModuleInjector.Sync.createAndResolve(AppModule, []);
      const before = injector.getAllMetadata().size;

      const metadata = injector.getAllMetadata();
      metadata.clear();
      metadata.set("injected", {} as any);

      /** a caller clearing its copy must not corrupt the injector */
      expect(injector.getAllMetadata().size).toBe(before);
      expect(injector.has(AppModule)).toBe(true);
      expect(injector.getAllMetadata().has("injected")).toBe(false);
    });
  });

  describe("module graph", () => {
    it("should resolve an exported provider from the importing module", () => {
      const injector = ModuleInjector.Sync.createAndResolve(AppModule, []);
      const appInjector = injector.getInjector(AppModule);
      expect(appInjector.get(SharedService)).toBeInstanceOf(SharedService);
    });

    it("should refuse to initialize the same module twice", () => {
      expect(() => ModuleInjector.Sync.createAndResolve(AppModule, []).createAndResolve(
        AppModule,
        undefined as any
      )).toThrow(/is already initialized/);
    });

    it("should keep the shared providers on a parent injector", () => {
      const injector = ModuleInjector.Sync.createAndResolve(AppModule, [SharedService]);
      const appInjector = injector.getInjector(AppModule);
      expect(appInjector.getParent()).toBeDefined();
      expect(appInjector.get(SharedService)).toBeInstanceOf(SharedService);
      expect(verifyProvider(AppModule).provide).toBe(AppModule);
    });
  });
});
