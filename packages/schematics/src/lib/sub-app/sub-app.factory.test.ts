import {HostTree} from "@angular-devkit/schematics";
import {SchematicTestRunner, UnitTestTree} from "@angular-devkit/schematics/testing";
import * as path from "path";
import {SubAppOptions} from "./sub-app.schema";

describe("Sub App Factory", () => {
  const runner: SchematicTestRunner = new SchematicTestRunner(
    ".",
    path.join(process.cwd(), "src/collection.json")
  );

  it("should write a complete application under apps/<name>", async () => {
    const options: SubAppOptions = {name: "admin", flat: true} as SubAppOptions;
    const tree: UnitTestTree = await runner.runSchematic("sub-app", options);

    expect(tree.files).toContain("/apps/admin/src/bootstrap.ts");
    expect(tree.files).toContain("/apps/admin/src/app.module.ts");
    expect(tree.files).toContain("/apps/admin/package.json");
    /** the templates come from the application schematic, so the workspace files come along */
    expect(tree.files).toContain("/apps/admin/typeix-cli.json");
  });

  it("should register the application and mark the workspace as a monorepo", async () => {
    const options: SubAppOptions = {name: "admin"} as SubAppOptions;
    const seed = new UnitTestTree(new HostTree());
    seed.create("/typeix-cli.json", JSON.stringify({collection: "@typeix/schematics", sourceRoot: "src"}));
    const tree = await runner.runSchematic("sub-app", options, seed);

    const config = JSON.parse(tree.readContent("/typeix-cli.json"));
    expect(config.monorepo).toBe(true);
    expect(config.projects.admin).toEqual({
      type: "application",
      root: "apps/admin",
      sourceRoot: "apps/admin/src",
      entryFile: "bootstrap.ts"
    });
    expect(config.sourceRoot).toBe("src");
  });

  it("should honour an explicit root", async () => {
    const options: SubAppOptions = {name: "admin", root: "services/admin"} as SubAppOptions;
    const tree = await runner.runSchematic("sub-app", options);

    expect(tree.files).toContain("/services/admin/src/bootstrap.ts");
  });

  it("should not invent a workspace config when there is none", async () => {
    const tree = await runner.runSchematic("sub-app", {name: "admin"} as SubAppOptions);
    expect(tree.files).not.toContain("/typeix-cli.json");
  });

  it("should generate the javascript variant", async () => {
    const options: SubAppOptions = {name: "admin", language: "js"} as SubAppOptions;
    const tree = await runner.runSchematic("sub-app", options);

    expect(tree.files).toContain("/apps/admin/src/bootstrap.js");
    expect(tree.files).toContain("/apps/admin/src/app.module.js");
  });

  it("should refuse an empty name", async () => {
    await expect(runner.runSchematic("sub-app", {name: ""} as SubAppOptions))
      .rejects.toThrow(/Option \(name\) is required/);
  });
});
