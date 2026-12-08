import {SchematicTestRunner, UnitTestTree} from "@angular-devkit/schematics/testing";
import * as path from "path";
import {ClassOptions} from "./class.schema";

describe("Class Factory", () => {
  const runner: SchematicTestRunner = new SchematicTestRunner(
    ".",
    path.join(process.cwd(), "src/collection.json")
  );

  it("should generate a class and its spec in a folder", async () => {
    const options: ClassOptions = {name: "money"};
    const tree: UnitTestTree = await runner.runSchematic("class", options);

    expect(tree.files).toContain("/money/money.ts");
    expect(tree.files).toContain("/money/money.spec.ts");
    expect(tree.readContent("/money/money.ts")).toContain("export class Money");
  });

  it("should generate a flat class when asked", async () => {
    const options: ClassOptions = {name: "money", flat: true};
    const tree: UnitTestTree = await runner.runSchematic("class", options);

    expect(tree.files).toContain("/money.ts");
  });

  it("should dasherize the file name and classify the class name", async () => {
    const options: ClassOptions = {name: "MoneyBag", flat: true};
    const tree: UnitTestTree = await runner.runSchematic("class", options);

    expect(tree.files).toContain("/money-bag.ts");
    expect(tree.readContent("/money-bag.ts")).toContain("export class MoneyBag");
  });

  it("should skip the spec file when spec is false", async () => {
    const options: ClassOptions = {name: "money", spec: false};
    const tree: UnitTestTree = await runner.runSchematic("class", options);

    expect(tree.files).toContain("/money/money.ts");
    expect(tree.files).not.toContain("/money/money.spec.ts");
  });

  it("should generate the javascript variant", async () => {
    const options: ClassOptions = {name: "money", language: "js", flat: true};
    const tree: UnitTestTree = await runner.runSchematic("class", options);

    expect(tree.files).toContain("/money.js");
    expect(tree.readContent("/money.js")).toContain("export class Money");
  });

  it("should refuse an empty name", async () => {
    await expect(runner.runSchematic("class", {name: ""}))
      .rejects.toThrow(/Option \(name\) is required/);
  });
});
