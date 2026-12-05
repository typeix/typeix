import {Controller, pipeServer, RootModule} from "@typeix/resty";
import {Destination, StompController} from "../decorators";
import {StompHub} from "../session";
import {getStompDefinitions} from "./server";

/**
 * A module injector for a root module, without piping a server.
 * @param Application root module
 */
function createModuleInjector(Application: Function): any {
  const {ModuleInjector} = require("@typeix/modules");
  return ModuleInjector.Sync.createAndResolve(Application, []);
}

@Controller({path: "/plain"})
class PlainController {
}

@RootModule({shared_providers: [], controllers: []})
class EmptyApplication {
}

describe("controller discovery", () => {

  it("should ignore a controller that is not a stomp controller", () => {
    @RootModule({shared_providers: [], controllers: [PlainController]})
    class Application {
    }
    expect(getStompDefinitions(createModuleInjector(Application))).toEqual([]);
  });

  it("should collect destinations, hooks and the controller metadata", () => {
    @StompController({path: "/one"})
    class OneController {
      @Destination("/a")
      a(): void {
      }
    }
    @RootModule({shared_providers: [], controllers: [OneController]})
    class Application {
    }
    const [definition] = getStompDefinitions(createModuleInjector(Application));
    expect(definition.destinations).toHaveLength(1);
    expect(definition.controller.metadata.path).toBe("/one");
    expect(definition.module.provider).toBeTruthy();
  });

  it("should report the same destination declared twice", () => {
    @StompController({path: "/two"})
    class TwoController {
      @Destination("/same")
      one(): void {
      }
      @Destination("/same")
      two(): void {
      }
    }
    @RootModule({shared_providers: [], controllers: [TwoController]})
    class Application {
    }
    expect(() => getStompDefinitions(createModuleInjector(Application))).toThrow(/declared more than once/);
  });

  it("should report two controllers claiming the same destination", () => {
    @StompController({path: "/three"})
    class ThreeController {
      @Destination("/shared")
      handle(): void {
      }
    }
    @StompController({path: "/four"})
    class FourController {
      @Destination("/shared")
      handle(): void {
      }
    }
    @RootModule({shared_providers: [], controllers: [ThreeController, FourController]})
    class Application {
    }
    expect(() => getStompDefinitions(createModuleInjector(Application))).toThrow(/claimed by both/);
  });

  it("should report a malformed destination pattern at boot", () => {
    @StompController({path: "/five"})
    class FiveController {
      @Destination("/a/<room")
      handle(): void {
      }
    }
    @RootModule({shared_providers: [], controllers: [FiveController]})
    class Application {
    }
    expect(() => getStompDefinitions(createModuleInjector(Application))).toThrow(/unclosed capture/);
  });

  it("should accept an application with no stomp controller", () => {
    expect(getStompDefinitions(createModuleInjector(EmptyApplication))).toEqual([]);
  });

  it("should keep a hub the application declared", async () => {
    /** a replaceable hub is part of the contract: routing can be overridden in shared_providers */
    const custom = new StompHub({queuePrefix: "/jobs"});
    @RootModule({shared_providers: [{provide: StompHub, useValue: custom}], controllers: []})
    class Application {
    }
    const {pipeStomp} = await import("../servers/server");
    const server = (await import("http")).createServer();
    await pipeServer(server, Application);
    const moduleInjector: any = await pipeStomp(server, Application);
    expect(moduleInjector.getInjector(Application).get(StompHub)).toBe(custom);
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
});

