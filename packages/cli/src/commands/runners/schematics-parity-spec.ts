import * as fs from "fs";
import * as path from "path";
import {schematics} from "../runners/schematics";

/**
 * The CLI keeps its own list of generators to validate `typeix generate` and to print `--help`.
 * The collection is the source of truth, so a name in one and not the other is a defect: the help
 * would advertise something that fails validation, or a working generator would be unreachable.
 */
describe("schematic list parity", () => {
  const collection = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "../schematics/src/collection.json"), "utf8")
  );
  const declared: Array<string> = Object.keys(collection.schematics);

  it("should list every generator the collection declares", () => {
    for (const name of declared) {
      expect(schematics.map(item => item.name)).toContain(name);
    }
  });

  it("should not list a generator the collection does not declare", () => {
    for (const item of schematics) {
      expect(declared).toContain(item.name);
    }
  });

  it("should keep aliases unique and non-empty", () => {
    const aliases = schematics.map(item => item.alias);
    expect(new Set(aliases).size).toBe(aliases.length);
    expect(aliases.every(alias => alias.length > 0)).toBe(true);
  });

  it("should give every generator a description", () => {
    for (const item of schematics) {
      expect(item.description.length).toBeGreaterThan(0);
    }
  });
});
