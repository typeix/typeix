import {HostTree} from "@angular-devkit/schematics";
import {SchematicTestRunner, UnitTestTree} from "@angular-devkit/schematics/testing";
import * as path from "path";
import {LibraryOptions} from "./library.schema";

describe("Library Factory", () => {
  const runner: SchematicTestRunner = new SchematicTestRunner(
    ".",
    path.join(process.cwd(), "src/collection.json")
  );

  /** a tree that carries a workspace config, so registration can be observed */
  async function workspace(): Promise<UnitTestTree> {
    const tree = await runner.runSchematic("library", {name: "shared", root: "libs/shared"});
    return tree;
  }

  it("should write the package under libs/<name>", async () => {
    const tree: UnitTestTree = await workspace();

    expect(tree.files).toContain("/libs/shared/package.json");
    expect(tree.files).toContain("/libs/shared/tsconfig.lib.json");
    expect(tree.files).toContain("/libs/shared/src/index.ts");
    expect(tree.files).toContain("/libs/shared/src/lib/shared.ts");
  });

  it("should export the entry point from index", async () => {
    const tree = await workspace();
    expect(tree.readContent("/libs/shared/src/index.ts")).toContain('export * from "./lib/shared"');
  });

  it("should name the package from the library name", async () => {
    const tree = await workspace();
    const pkg = JSON.parse(tree.readContent("/libs/shared/package.json"));
    expect(pkg.name).toBe("@shared/core");
    expect(pkg.engines.node).toBe("^26.0.0");
  });

  it("should honour an explicit packageName", async () => {
    const options: LibraryOptions = {name: "shared", root: "libs/shared", packageName: "@acme/shared"};
    const tree = await runner.runSchematic("library", options);
    expect(JSON.parse(tree.readContent("/libs/shared/package.json")).name).toBe("@acme/shared");
  });

  it("should register the project when the tree is a workspace", async () => {
    const options: LibraryOptions = {name: "shared", root: "libs/shared"};
    /** a tree carrying a workspace config, which is what registration reads */
    const seed = new UnitTestTree(new HostTree());
    seed.create("/typeix-cli.json", JSON.stringify({collection: "@typeix/schematics", sourceRoot: "src"}));
    const tree = await runner.runSchematic("library", options, seed);
    const config = JSON.parse(tree.readContent("/typeix-cli.json"));
    expect(config.monorepo).toBe(true);
    expect(config.projects.shared).toEqual({
      type: "library",
      root: "libs/shared",
      sourceRoot: "libs/shared/src",
      entryFile: "index.ts"
    });
    /** the existing keys must survive */
    expect(config.sourceRoot).toBe("src");
  });

  it("should not invent a workspace config when there is none", async () => {
    const tree = await workspace();
    expect(tree.files).not.toContain("/typeix-cli.json");
  });

  it("should skip the spec file when spec is false", async () => {
    const options: LibraryOptions = {name: "shared", root: "libs/shared", spec: false};
    const tree = await runner.runSchematic("library", options);
    expect(tree.files).toContain("/libs/shared/src/lib/shared.ts");
    expect(tree.files).not.toContain("/libs/shared/src/lib/shared.spec.ts");
  });

  it("should generate the javascript variant", async () => {
    const options: LibraryOptions = {name: "shared", root: "libs/shared", language: "js"};
    const tree = await runner.runSchematic("library", options);
    expect(tree.files).toContain("/libs/shared/src/index.js");
    expect(tree.files).toContain("/libs/shared/src/lib/shared.js");
    expect(tree.files).not.toContain("/libs/shared/tsconfig.lib.json");
  });

  it("should refuse an empty name", async () => {
    await expect(runner.runSchematic("library", {name: ""}))
      .rejects.toThrow(/Option \(name\) is required/);
  });
});
