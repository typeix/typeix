import {Diagnostics} from "./diagnostics";

describe("Diagnostics", () => {

  it("should collect warnings and errors", () => {
    const diagnostics = new Diagnostics();
    expect(diagnostics.empty).toBe(true);
    diagnostics.warn("a", "first");
    diagnostics.error("b", "second");
    expect(diagnostics.empty).toBe(false);
    expect(diagnostics.all).toEqual([
      {level: "warn", code: "a", message: "first"},
      {level: "error", code: "b", message: "second"}
    ]);
    expect(diagnostics.warnings.map(item => item.code)).toEqual(["a"]);
    expect(diagnostics.errors.map(item => item.code)).toEqual(["b"]);
  });

  it("should deduplicate identical entries", () => {
    const diagnostics = new Diagnostics();
    diagnostics.warn("a", "same");
    diagnostics.warn("a", "same");
    expect(diagnostics.all.length).toBe(1);
  });

  it("should return a copy", () => {
    const diagnostics = new Diagnostics();
    diagnostics.warn("a", "x");
    diagnostics.all.push({level: "warn", code: "b", message: "y"});
    expect(diagnostics.all.length).toBe(1);
  });

  it("should format to a readable string", () => {
    const diagnostics = new Diagnostics();
    diagnostics.warn("a", "first");
    diagnostics.error("b", "second");
    expect(diagnostics.toString()).toBe(
      "[resty-graphql] warn: first\n[resty-graphql] error: second"
    );
  });
});
