import {join} from "path";
import {Module, RootModule} from "@typeix/resty";
import {createModuleInjector} from "@typeix/resty";
import {GrpcController} from "../decorators/controller";
import {BidiStream, ClientStream, ServerStream, Unary} from "../decorators/methods";
import {GrpcConfiguration} from "../decorators/configuration";
import {getGrpcDefinitions, validateDefinitions} from "./discovery";
import {loadProtos} from "./proto";

const FIXTURES = join(__dirname, "fixtures");
const protos = loadProtos(["hello.proto", "vault.proto"], {}, FIXTURES);

@GrpcController({service: "hello.HelloService"})
class GreeterController {
  @Unary()
  sayHello(): object {
    return {message: "hi"};
  }
}

@GrpcController({
  service: "vault.VaultService",
  providers: [{provide: "session", useValue: {}}],
  interceptors: []
})
class VaultController {
  @Unary()
  stats(): object {
    return {};
  }

  @ClientStream()
  upload(): object {
    return {};
  }

  @ServerStream()
  download(): object {
    return {};
  }

  @BidiStream()
  sync(): void {
    return undefined;
  }
}

@Module({providers: [], controllers: [VaultController]})
class VaultModule {
}

describe("discovery against a real module graph", () => {

  it("should find every declared controller", async () => {
    @GrpcConfiguration({protoPath: ["hello.proto"], health: true})
    @RootModule({shared_providers: [], controllers: [GreeterController]})
    class Application {
    }
    const {moduleInjector} = await createModuleInjector(Application);
    const {definitions} = getGrpcDefinitions(moduleInjector);
    expect(definitions).toHaveLength(1);
    expect(definitions[0].service).toBe("hello.HelloService");
    expect(definitions[0].handlers.map(item => item.shape)).toEqual(["unary"]);
  });

  it("should find a controller declared by an imported module", async () => {
    @RootModule({shared_providers: [], controllers: [GreeterController], imports: [VaultModule]})
    class Application {
    }
    const {moduleInjector} = await createModuleInjector(Application);
    const {definitions} = getGrpcDefinitions(moduleInjector);
    expect(definitions.map(item => item.service).sort()).toEqual(["hello.HelloService", "vault.VaultService"]);
  });

  it("should carry the controller providers and interceptors", async () => {
    @RootModule({shared_providers: [], controllers: [VaultController]})
    class Application {
    }
    const {moduleInjector} = await createModuleInjector(Application);
    const {definitions} = getGrpcDefinitions(moduleInjector);
    const vault = definitions.find(item => item.service === "vault.VaultService")!;
    expect(vault.providers).toHaveLength(1);
    expect(vault.interceptors).toEqual([]);
  });

  it("should collect all four handler shapes", async () => {
    @RootModule({shared_providers: [], controllers: [VaultController]})
    class Application {
    }
    const {moduleInjector} = await createModuleInjector(Application);
    const {definitions} = getGrpcDefinitions(moduleInjector);
    const shapes = definitions[0].handlers.map(item => item.shape);
    expect(shapes).toEqual(["unary", "client-stream", "server-stream", "bidi"]);
  });

  it("should validate the discovered controllers against the protos", async () => {
    @RootModule({shared_providers: [], controllers: [GreeterController, VaultController]})
    class Application {
    }
    const {moduleInjector} = await createModuleInjector(Application);
    const {definitions} = getGrpcDefinitions(moduleInjector);
    expect(() => validateDefinitions(definitions, protos.services, {partialServices: true})).not.toThrow();
  });

  it("should find nothing when no controller is declared", async () => {
    @Module({providers: [], controllers: []})
    class EmptyModule {
    }
    @RootModule({shared_providers: [], controllers: [], imports: [EmptyModule]})
    class Application {
    }
    const {moduleInjector} = await createModuleInjector(Application);
    expect(getGrpcDefinitions(moduleInjector).definitions).toEqual([]);
  });
});
