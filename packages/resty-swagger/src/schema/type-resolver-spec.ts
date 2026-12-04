import {
  enumSchema,
  enumValues,
  isEnumType,
  isPrimitiveType,
  resolveSchema,
  resolveTypeArg,
  schemaFromOptions,
  SchemaRegistry
} from "./index";

enum NumericRole {
  Admin,
  User
}

enum StringRole {
  Admin = "admin",
  User = "user"
}

class Model {
}

describe("type-resolver", () => {

  let registry: SchemaRegistry;

  beforeEach(() => {
    registry = new SchemaRegistry();
  });

  it("should detect numeric and string enums", () => {
    expect(isEnumType(NumericRole)).toBe(true);
    expect(isEnumType(StringRole)).toBe(true);
    expect(isEnumType(undefined)).toBe(false);
    expect(isEnumType({})).toBe(false);
    expect(isEnumType([])).toBe(false);
    expect(isEnumType({a: Model})).toBe(false);
  });

  it("should extract enum values without numeric reverse mapping", () => {
    expect(enumValues(NumericRole)).toEqual([0, 1]);
    expect(enumValues(StringRole)).toEqual(["admin", "user"]);
  });

  it("should build enum schema", () => {
    expect(enumSchema(NumericRole)).toEqual({type: "integer", enum: [0, 1]});
    expect(enumSchema(StringRole)).toEqual({type: "string", enum: ["admin", "user"]});
  });

  it("should detect primitive types", () => {
    expect(isPrimitiveType(String)).toBe(true);
    expect(isPrimitiveType(Number)).toBe(true);
    expect(isPrimitiveType(Boolean)).toBe(true);
    expect(isPrimitiveType(Date)).toBe(true);
    expect(isPrimitiveType(Array)).toBe(true);
    expect(isPrimitiveType(Buffer)).toBe(true);
    expect(isPrimitiveType(Model)).toBe(false);
  });

  it("should resolve lazy type references without invoking classes", () => {
    expect(resolveTypeArg(() => [Model])).toEqual([Model]);
    expect(resolveTypeArg(Model)).toBe(Model);
    expect(resolveTypeArg("string")).toBe("string");
  });

  it("should resolve empty schema for unknown types", () => {
    expect(resolveSchema(undefined, registry)).toEqual({});
    expect(resolveSchema(resolveTypeArg(() => ["x"]), registry)).toEqual({type: "array", items: {}});
  });

  it("should resolve arrays and primitives", () => {
    expect(resolveSchema([Model], registry)).toEqual({type: "array", items: {$ref: "#/components/schemas/Model"}});
    expect(resolveSchema(Array, registry)).toEqual({type: "array", items: {}});
    expect(resolveSchema(String, registry)).toEqual({type: "string"});
    expect(resolveSchema(BigInt, registry)).toEqual({type: "integer", format: "int64"});
    expect(resolveSchema(Date, registry)).toEqual({type: "string", format: "date-time"});
    expect(resolveSchema(Buffer, registry)).toEqual({type: "string", format: "binary"});
  });

  it("should reference model classes as components", () => {
    expect(resolveSchema(Model, registry)).toEqual({$ref: "#/components/schemas/Model"});
    expect(registry.getSchemas().Model).toBeDefined();
  });

  it("should report Object, Function and Promise", () => {
    const warnings: Array<string> = [];
    const context = {register: registry.register.bind(registry), warn: (message: string) => warnings.push(message)};
    expect(resolveSchema(Object, context)).toEqual({});
    expect(resolveSchema(Function, context)).toEqual({});
    expect(resolveSchema(Promise, context)).toEqual({});
    expect(warnings.length).toBe(3);
  });

  it("should merge decorator options with reflected type", () => {
    expect(schemaFromOptions({}, registry, String)).toEqual({type: "string"});
    expect(schemaFromOptions({type: Number}, registry, String)).toEqual({type: "number"});
    expect(schemaFromOptions({enum: StringRole}, registry)).toEqual({type: "string", enum: ["admin", "user"]});
    expect(schemaFromOptions({schema: {type: "boolean"}}, registry)).toEqual({type: "boolean"});
    expect(schemaFromOptions({}, registry, undefined)).toEqual({type: "string"});
  });
});
