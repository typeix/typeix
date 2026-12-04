import {GraphQLList, GraphQLNonNull, GraphQLString} from "graphql";
import {Field, InputType, ObjectType} from "../decorators";
import {getClassMetadataSafe} from "../helpers/decorator-safe";
import {
  findDecorator,
  findAllDecorators,
  getDesignParamTypes,
  getDesignReturnType,
  getProviderClass,
  getTargetMetadata
} from "../helpers/metadata";
import {enumMemberNames, isEnumType} from "./enum-values";
import {TypeRegistry} from "./type-registry";

enum Numeric {
  A,
  B
}

enum Text {
  A = "a",
  B = "b"
}

@ObjectType("NamedList")
class ListHolder {
  @Field({type: () => String, isArray: true})
  tags: string[];

  @Field({type: () => String, isArray: true, nullable: true})
  optionalTags: string[];
}

@InputType()
class WithDefault {
  @Field({defaultValue: "x"})
  value: string;
}

@ObjectType("Collision")
class FirstCollision {
  @Field()
  a: string;
}

@ObjectType("Collision")
class SecondCollision {
  @Field()
  b: string;
}

describe("edge cases", () => {

  let warnings: Array<string>;
  let registry: TypeRegistry;

  beforeEach(() => {
    warnings = [];
    registry = new TypeRegistry(message => warnings.push(message));
  });

  it("should build list fields explicitly", () => {
    const fields = registry.registerOutput(ListHolder).getFields();
    expect(String(fields.tags.type)).toBe("[String!]!");
    expect(String(fields.optionalTags.type)).toBe("[String!]");
  });

  it("should honour a default value as optional input field", () => {
    const fields = registry.registerInput(WithDefault).getFields();
    expect(String(fields.value.type)).toBe("String");
    expect(fields.value.defaultValue).toBe("x");
  });

  it("should rename a colliding type name and warn", () => {
    expect(registry.registerOutput(FirstCollision).name).toBe("Collision");
    expect(registry.registerOutput(SecondCollision).name).toBe("Collision1");
    expect(warnings.join("\n")).toContain("type name \"Collision\" is already used");
  });

  it("should expose the registered name", () => {
    expect(registry.getName(FirstCollision)).toBeUndefined();
    registry.registerOutput(FirstCollision);
    expect(registry.getName(FirstCollision)).toBe("Collision");
  });

  it("should fall back to a string when a field cannot be typed", () => {
    @ObjectType()
    class Broken {
      @Field()
      erased: any;

      @Field({nullable: true})
      erasedNullable: any;
    }
    const fields = registry.registerOutput(Broken).getFields();
    /** the fallback keeps the declared nullability */
    expect(String(fields.erased.type)).toBe("String!");
    expect(String(fields.erasedNullable.type)).toBe("String");
    expect(warnings.join("\n")).toContain("Broken.erased");
  });

  it("should throw for a missing type", () => {
    expect(() => registry.mapType(undefined, true)).toThrow(/not resolvable/);
  });

  it("should list input field names without building a schema", () => {
    expect(registry.getInputFieldNames(WithDefault)).toEqual(["value"]);
  });

  it("should detect enums and their member names", () => {
    expect(isEnumType(Numeric)).toBe(true);
    expect(isEnumType(Text)).toBe(true);
    expect(isEnumType(null)).toBe(false);
    expect(isEnumType([])).toBe(false);
    expect(isEnumType({})).toBe(false);
    expect(enumMemberNames(Numeric)).toEqual(["A", "B"]);
    expect(enumMemberNames(null)).toEqual([]);
  });

  it("should read decorator metadata safely", () => {
    expect(getClassMetadataSafe(ObjectType, ListHolder)).toEqual({name: "NamedList"});
    /** a decorator that is not used on the class has no metadata */
    expect(getClassMetadataSafe(ObjectType, FirstCollision)).toEqual({name: "Collision"});
    expect(getClassMetadataSafe(InputType, FirstCollision)).toBeUndefined();
    expect(getClassMetadataSafe(ObjectType, undefined as any)).toBeUndefined();
  });

  it("should expose metadata helpers", () => {
    const records = getTargetMetadata(ListHolder);
    expect(findDecorator(records, ObjectType)?.args).toEqual({name: "NamedList"});
    expect(findDecorator(records, Field, "tags")?.args.type).toBeDefined();
    expect(findAllDecorators(records, Field).length).toBe(2);

    class Plain {
      method() {
        return undefined;
      }
    }
    expect(getTargetMetadata(null as any)).toEqual([]);
    expect(getDesignParamTypes(getTargetMetadata(Plain), "method")).toEqual([]);
    expect(getDesignReturnType(getTargetMetadata(Plain), "method")).toBeUndefined();
  });

  it("should resolve a provider to its class", () => {
    expect(getProviderClass(PlainClass)).toBe(PlainClass);
    expect(getProviderClass({provide: PlainClass, useClass: PlainClass})).toBe(PlainClass);
    expect(getProviderClass({provide: "token"})).toBe("token");
  });

  it("should keep a list type non null when nullable is false", () => {
    expect(registry.mapType([String], false) instanceof GraphQLNonNull).toBe(true);
    expect(registry.mapType([String], true) instanceof GraphQLList).toBe(true);
    expect(registry.mapType(String, true)).toBe(GraphQLString);
  });
});

class PlainClass {
}
