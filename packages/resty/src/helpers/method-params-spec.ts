import {getAllMetadataForTarget} from "@typeix/metadata";
import {Inject} from "@typeix/di";
import {getMethodParams} from "./server";
import {Controller} from "../decorators/controller";
import {GET} from "../decorators/rest";
import {PathParam} from "../decorators/path-param";

const TOKEN = "PARAM_TOKEN";

@Controller({path: "/probe"})
class ProbeController {
  @GET("/<id>")
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  read(@PathParam("id") id: string, @Inject(TOKEN) token: string): string {
    return id;
  }
}

function declaredTypes(Class: Function, method: string | symbol): Array<string> {
  return (getAllMetadataForTarget(Class)
    .find(item => item.propertyKey === method && item.metadataKey === "design:paramtypes")
    ?.args ?? []).map((item: any) => typeof item === "function" ? item.name : String(item));
}

describe("getMethodParams", () => {

  it("should resolve tokens without mutating the shared design:paramtypes", () => {
    const all = getAllMetadataForTarget(ProbeController);
    const before = declaredTypes(ProbeController, "read");

    const resolved = getMethodParams(all, "read");

    expect(resolved[1]).toBe(TOKEN);
    expect(declaredTypes(ProbeController, "read")).toEqual(before);
  });

  it("should keep declared types readable after resolution", () => {
    const all = getAllMetadataForTarget(ProbeController);
    getMethodParams(all, "read");
    getMethodParams(all, "read");

    /** resty-ws, swagger and graphql read this array through @typeix/metadata */
    const viaMetadata = getAllMetadataForTarget(ProbeController)
      .find(item => item.propertyKey === "read" && item.metadataKey === "design:paramtypes")
      ?.args;
    expect(viaMetadata.map((item: any) => typeof item === "function" ? item.name : String(item)))
      .toEqual(["String", "String"]);
  });

  it("should return a fresh array each call", () => {
    const all = getAllMetadataForTarget(ProbeController);
    const first = getMethodParams(all, "read");
    const second = getMethodParams(all, "read");
    expect(second).not.toBe(first);
    expect(second).toEqual(first);
  });

  it("should return an empty list when a method has no param types", () => {
    expect(getMethodParams([], "missing")).toEqual([]);
  });

  it("should keep tokens when the method has no declared types", () => {
    const metadata: Array<any> = [
      {
        args: {token: TOKEN},
        metadataKey: "@typeix:parameter:Inject:0",
        propertyKey: "run",
        paramIndex: 0,
        type: "parameter"
      }
    ];
    expect(getMethodParams(metadata, "run")).toEqual([TOKEN]);
  });
});
