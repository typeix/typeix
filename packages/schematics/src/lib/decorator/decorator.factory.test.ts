import {SchematicTestRunner, UnitTestTree} from "@angular-devkit/schematics/testing";
import * as path from "path";
import {DecoratorOptions} from "./decorator.schema";

describe("Decorator Factory", () => {
  const runner: SchematicTestRunner = new SchematicTestRunner(
    ".",
    path.join(process.cwd(), "src/collection.json")
  );

  it("should generate a decorator and its spec", async () => {
    const options: DecoratorOptions = {name: "cached"};
    const tree: UnitTestTree = await runner.runSchematic("decorator", options);

    expect(tree.files).toContain("/cached/cached.ts");
    expect(tree.files).toContain("/cached/cached.spec.ts");
    const content = tree.readContent("/cached/cached.ts");
    /** the framework factory, not a hand-rolled metadata write */
    expect(content).toContain("createMethodDecorator");
    expect(content).toContain("export function Cached(): MethodDecorator");
  });

  it("should generate a flat decorator when asked", async () => {
    const options: DecoratorOptions = {name: "cached", flat: true};
    const tree: UnitTestTree = await runner.runSchematic("decorator", options);

    expect(tree.files).toContain("/cached.ts");
  });

  it("should skip the spec file when spec is false", async () => {
    const options: DecoratorOptions = {name: "cached", spec: false};
    const tree: UnitTestTree = await runner.runSchematic("decorator", options);

    expect(tree.files).toContain("/cached/cached.ts");
    expect(tree.files).not.toContain("/cached/cached.spec.ts");
  });

  it("should generate the javascript variant without types", async () => {
    const options: DecoratorOptions = {name: "cached", language: "js", flat: true};
    const tree: UnitTestTree = await runner.runSchematic("decorator", options);

    expect(tree.files).toContain("/cached.js");
    expect(tree.readContent("/cached.js")).toContain("export function Cached()");
    expect(tree.readContent("/cached.js")).not.toContain(": MethodDecorator");
  });

  it("should refuse an empty name", async () => {
    await expect(runner.runSchematic("decorator", {name: ""}))
      .rejects.toThrow(/Option \(name\) is required/);
  });
});
