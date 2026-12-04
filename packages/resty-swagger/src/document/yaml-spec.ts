import {toYaml} from "./yaml";

describe("yaml", () => {

  it("should emit a nested document", () => {
    expect(toYaml({
      openapi: "3.1.0",
      info: {title: "Users API", version: "1.0.0"},
      paths: {}
    })).toBe(
      "openapi: \"3.1.0\"\n" +
      "info:\n" +
      "  title: \"Users API\"\n" +
      "  version: \"1.0.0\"\n" +
      "paths: {}\n"
    );
  });

  it("should emit arrays of objects", () => {
    expect(toYaml({tags: [{name: "a"}, {name: "b"}]})).toBe(
      "tags:\n" +
      "  - name: \"a\"\n" +
      "  - name: \"b\"\n"
    );
  });

  it("should emit scalar arrays and null", () => {
    expect(toYaml({enum: ["a", 1, true, null], empty: []})).toBe(
      "enum:\n" +
      "  - \"a\"\n" +
      "  - 1\n" +
      "  - true\n" +
      "  - null\n" +
      "empty: []\n"
    );
  });

  it("should quote path like keys", () => {
    expect(toYaml({"/users/{id}": {get: {responses: {"200": {description: "OK"}}}}})).toBe(
      "\"/users/{id}\":\n" +
      "  get:\n" +
      "    responses:\n" +
      "      \"200\":\n" +
      "        description: \"OK\"\n"
    );
  });

  it("should escape multiline strings and skip undefined", () => {
    const yaml = toYaml({description: "line1\nline2", skipped: undefined});
    expect(yaml).toBe("description: \"line1\\nline2\"\n");
  });

  it("should emit empty objects and nested arrays", () => {
    expect(toYaml({a: {}, b: [[1], []]})).toBe(
      "a: {}\n" +
      "b:\n" +
      "  - - 1\n" +
      "  - []\n"
    );
  });

  it("should not emit invalid numbers", () => {
    expect(toYaml({a: Infinity, b: NaN})).toBe("a: null\nb: null\n");
  });
});
