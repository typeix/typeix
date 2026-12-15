import {Body, RootModule} from "@typeix/resty";
import {ApiExcludeEndpoint, ApiOperation, SwaggerModule} from "@typeix/resty-swagger";
import {AIController, Chat, Complete} from "../decorators";
import {getAIRouteDefinitions} from "./document";

class Transcript {
  text: string;
}

@AIController({path: "/agent"})
class AgentController {
  @Chat({model: "fast"})
  @ApiOperation({summary: "Talk to the agent"})
  async support(@Body({type: Transcript}) transcript: Transcript): Promise<void> {
    return undefined;
  }

  @Complete({path: "label"})
  async classify(): Promise<any> {
    return {label: "billing"};
  }

  @Chat()
  @ApiExcludeEndpoint()
  async hidden(): Promise<void> {
    return undefined;
  }
}

class FeatureModule {
}

@RootModule({controllers: [], path: "/api"})
class Application {
}

/**
 * A module injector backed by a map, so the scanner runs without booting an application.
 * @param controllers the controllers of the one module
 */
function injectorWith(controllers: Array<any>): any {
  return {
    getAllMetadata: (): Map<any, any> => new Map([[FeatureModule, {controllers}]])
  };
}

describe("AI route document definitions", () => {

  it("should present every AI route as a POST, the only verb the document builder accepts", () => {
    const definitions = getAIRouteDefinitions(injectorWith([AgentController]));
    expect(definitions).toHaveLength(3);
    expect(definitions.map(item => item.path)).toEqual(["/agent/support", "/agent/hidden", "/agent/label"]);
    for (const definition of definitions) {
      expect(definition.method.decorator!.name).toBe("POST");
      expect(definition.method.type).toBe("method");
      expect(typeof definition.method.propertyKey).toBe("string");
    }
  });

  it("should keep the metadata the builder reads for everything but the verb", () => {
    const support = getAIRouteDefinitions(injectorWith([AgentController]))[0];
    expect(support.allControllerMetadata.some(item => item.decorator === Chat && item.propertyKey === "support"))
      .toBe(true);
    expect(support.controller.metadata.path).toBe("/agent");
    expect(support.controller.provider.provide).toBe(AgentController);
    expect(support.module!.provider.provide).toBe(FeatureModule);
    expect(support.module!.metadata.controllers).toContain(AgentController);
  });

  it("should document the routes, honouring @ApiOperation, @Body and @ApiExcludeEndpoint", () => {
    const document = SwaggerModule.createDocumentFromDefinitions(getAIRouteDefinitions(injectorWith([AgentController])));
    expect(Object.keys(document.paths).sort()).toEqual(["/agent/label", "/agent/support"]);
    expect(document.paths["/agent/support"].post.summary).toBe("Talk to the agent");
    expect(document.paths["/agent/support"].post.requestBody).toBeDefined();
    expect(document.paths["/agent/label"].post).toBeDefined();
    expect(document.paths["/agent/hidden"]).toBeUndefined();
  });

  it("should compose the paths against the root module when one is given", () => {
    const definitions = getAIRouteDefinitions(injectorWith([AgentController]), Application);
    expect(definitions.map(item => item.path)).toEqual(["/api/agent/support", "/api/agent/hidden", "/api/agent/label"]);
  });

  it("should return nothing for an application without AI controllers", () => {
    expect(getAIRouteDefinitions(injectorWith([]))).toEqual([]);
  });
});
