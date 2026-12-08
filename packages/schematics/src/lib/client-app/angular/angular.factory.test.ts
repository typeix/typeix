import {SchematicTestRunner} from "@angular-devkit/schematics/testing";
import * as path from "path";
import {AngularAppOptions} from "./angular.schema";

describe("Angular App Factory", () => {
  const runner: SchematicTestRunner = new SchematicTestRunner(
    ".", path.join(process.cwd(), "src/collection.json"));

  it("should name the missing delegate instead of failing with a module stack", async () => {
    /**
     * `@schematics/angular` is intentionally not a dependency, so in this repo it is absent. The
     * generator has to explain that, because a bare MODULE_NOT_FOUND reads like a broken package.
     */
    const options: AngularAppOptions = {name: "web"};
    await expect(runner.runSchematic("angular-app", options))
      .rejects.toThrow(/delegates to @schematics\/angular, which is not installed/);
  });

  it("should tell the reader how to install the delegate", async () => {
    await expect(runner.runSchematic("angular-app", {name: "web"}))
      .rejects.toThrow(/npm i -D @schematics\/angular/);
  });
});
