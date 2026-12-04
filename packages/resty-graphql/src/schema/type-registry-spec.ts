import {GraphQLString, GraphQLNonNull} from "graphql";
import {EnumType, Field, HideField, InputType, ObjectType} from "../decorators";
import {TypeRegistry} from "./type-registry";

enum Role {
  Admin,
  Member
}

const RoleEnum = EnumType(Role, {name: "Role", description: "User role"});

@ObjectType({description: "A user"})
class User {
  @Field()
  id: string;

  @Field({nullable: true})
  nickname: string;

  @Field(() => RoleEnum)
  role: Role;

  @Field(() => [Post])
  posts: Post[];

  @Field()
  createdAt: Date;

  @Field()
  score: number;

  @HideField()
  password: string;
}

@ObjectType()
class Post {
  @Field()
  title: string;

  @Field(() => User, {nullable: true})
  author: User;
}

@InputType()
class CreateUserInput {
  @Field()
  name: string;

  @Field({nullable: true})
  nickname: string;
}

@ObjectType()
class Empty {
}

describe("TypeRegistry", () => {

  let warnings: Array<string>;
  let registry: TypeRegistry;

  beforeEach(() => {
    warnings = [];
    registry = new TypeRegistry(message => warnings.push(message));
  });

  it("should map a decorated class to an object type", () => {
    const type = registry.registerOutput(User);
    expect(type.name).toBe("User");
    expect(type.description).toBe("A user");
    const fields = type.getFields();
    expect(Object.keys(fields)).toEqual(["id", "nickname", "role", "posts", "createdAt", "score"]);
  });

  it("should apply non null by default, nullable on request", () => {
    const fields = registry.registerOutput(User).getFields();
    expect(String(fields.id.type)).toBe("String!");
    expect(String(fields.nickname.type)).toBe("String");
    expect(String(fields.score.type)).toBe("Float!");
    expect(String(fields.createdAt.type)).toBe("DateTime!");
  });

  it("should map lists with non null items", () => {
    const fields = registry.registerOutput(User).getFields();
    expect(String(fields.posts.type)).toBe("[Post!]!");
  });

  it("should terminate circular models", () => {
    const fields = registry.registerOutput(Post).getFields();
    expect(String(fields.author.type)).toBe("User");
    expect(String(registry.registerOutput(User).getFields().posts.type)).toBe("[Post!]!");
  });

  it("should register enums once", () => {
    const fields = registry.registerOutput(User).getFields();
    expect(String(fields.role.type)).toBe("Role!");
    const role = registry.registerEnum(Role);
    expect(role.name).toBe("Role");
    expect(role.getValues().map(value => value.name)).toEqual(["Admin", "Member"]);
    expect(role.getValues().map(value => value.value)).toEqual([0, 1]);
  });

  it("should reject an enum without a registered name", () => {
    enum Unnamed {
      A
    }
    expect(() => registry.registerEnum(Unnamed)).toThrow(/without a name/);
  });

  it("should map input types", () => {
    const fields = registry.registerInput(CreateUserInput).getFields();
    expect(Object.keys(fields)).toEqual(["name", "nickname"]);
    expect(String(fields.name.type)).toBe("String!");
    expect(String(fields.nickname.type)).toBe("String");
  });

  it("should reuse a registered type", () => {
    expect(registry.registerOutput(User)).toBe(registry.registerOutput(User));
    expect(registry.registerInput(CreateUserInput)).toBe(registry.registerInput(CreateUserInput));
  });

  it("should resolve lazy thunks", () => {
    expect(registry.mapType(() => String, true)).toBe(GraphQLString);
    expect(registry.mapType(String, false) instanceof GraphQLNonNull).toBe(true);
  });

  it("should warn about a type with no fields", () => {
    registry.registerOutput(Empty).getFields();
    expect(warnings[0]).toContain("has no @Field decorated property");
  });

  it("should warn about an undecorated class", () => {
    class Plain {
    }
    expect(() => registry.mapType(Plain, true)).toThrow(/not decorated with @ObjectType or @InputType/);
  });

  it("should reject erased and promise types with an actionable message", () => {
    expect(() => registry.mapType(Array, true)).toThrow(/declare the item type with \(\) => \[Item\]/);
    expect(() => registry.mapType(Object, true)).toThrow(/reflected type is erased/);
    expect(() => registry.mapType(Function, true)).toThrow(/reflected type is erased/);
    expect(() => registry.mapType(Promise, true)).toThrow(/reflected return type is Promise/);
  });

  it("should register field resolvers including computed fields", () => {
    const type = registry.registerOutput(Post);
    registry.registerFieldResolver(Post, "summary", {
      type: new GraphQLNonNull(GraphQLString),
      args: {},
      resolve: () => "s"
    });
    const fields = type.getFields();
    expect(String(fields.summary.type)).toBe("String!");
    expect((fields.summary.resolve as any)({}, {}, {}, {})).toBe("s");
  });

  it("should let a field resolver override a decorated property resolver", () => {
    const type = registry.registerOutput(Post);
    const custom = () => "custom";
    registry.registerFieldResolver(Post, "title", {
      type: new GraphQLNonNull(GraphQLString),
      resolve: custom
    });
    expect(type.getFields().title.resolve).toBe(custom);
  });
});
