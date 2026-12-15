import {ApiHideProperty, ApiProperty, ApiSchema} from "../decorators";
import {SchemaRegistry} from "./schema-registry";

enum Role {
  Admin,
  User
}

@ApiSchema({name: "Profile", description: "User profile"})
class Profile {
  @ApiProperty()
  bio: string;
}

@ApiSchema({name: "User"})
class User {
  @ApiProperty({example: "u-1", description: "Stable id"})
  id: string;

  @ApiProperty({required: false})
  nickname: string;

  @ApiProperty({enum: Role, enumName: "Role"})
  role: Role;

  @ApiProperty({type: () => Profile})
  profile: Profile;

  @ApiProperty({type: () => Profile, isArray: true})
  profiles: Profile[];

  @ApiProperty({schema: {type: "object", additionalProperties: true}})
  meta: any;

  @ApiProperty({minLength: 2, maxLength: 64})
  name: string;

  @ApiProperty()
  createdAt: Date;

  @ApiHideProperty()
  password: string;
}

class TreeNode {
  @ApiProperty()
  name: string;

  @ApiProperty({type: () => [TreeNode]})
  children: TreeNode[];
}

class BaseModel {
  @ApiProperty()
  id: string;
}

class ChildModel extends BaseModel {
  @ApiProperty()
  name: string;

  @ApiProperty({description: "overridden"})
  id: string;
}

@ApiSchema({name: "Shared"})
class FirstShared {
  @ApiProperty()
  a: string;
}

@ApiSchema({name: "Shared"})
class SecondShared {
  @ApiProperty()
  b: string;
}

class EmptyModel {
}

describe("SchemaRegistry", () => {

  let warnings: Array<string>;
  let registry: SchemaRegistry;

  beforeEach(() => {
    warnings = [];
    registry = new SchemaRegistry(message => warnings.push(message));
  });

  it("should resolve object schema, required and hidden properties", () => {
    const name = registry.register(User);
    expect(name).toBe("User");
    const schemas = registry.getSchemas();
    const user = schemas.User;
    expect(user.type).toBe("object");
    expect(Object.keys(user.properties!)).toEqual([
      "id", "nickname", "role", "profile", "profiles", "meta", "name", "createdAt"
    ]);
    expect(user.required).toEqual(["id", "role", "profile", "profiles", "meta", "name", "createdAt"]);
    expect(user.properties!.id).toEqual({type: "string", example: "u-1", description: "Stable id"});
    expect(user.properties!.name).toEqual({type: "string", minLength: 2, maxLength: 64});
    expect(user.properties!.createdAt).toEqual({type: "string", format: "date-time"});
    expect(user.properties!.profile).toEqual({$ref: "#/components/schemas/Profile"});
    expect(user.properties!.profiles).toEqual({type: "array", items: {$ref: "#/components/schemas/Profile"}});
    expect(user.properties!.meta).toEqual({type: "object", additionalProperties: true});
    expect(user.properties!.role).toEqual({$ref: "#/components/schemas/Role"});
    expect(schemas.Role).toEqual({type: "integer", enum: [0, 1]});
    expect(schemas.Profile.description).toBe("User profile");
  });

  it("should reuse an already registered model", () => {
    expect(registry.register(User)).toBe("User");
    expect(registry.register(User)).toBe("User");
    expect(Object.keys(registry.getSchemas())).toEqual(["Role", "User", "Profile"]);
  });

  it("should terminate circular model graphs", () => {
    registry.register(TreeNode);
    const schema = registry.getSchemas().TreeNode;
    expect(schema.properties!.children).toEqual({
      type: "array",
      items: {$ref: "#/components/schemas/TreeNode"}
    });
  });

  it("should merge inherited properties and let the derived one win", () => {
    registry.register(ChildModel);
    const schema = registry.getSchemas().ChildModel;
    expect(Object.keys(schema.properties!)).toEqual(["name", "id"]);
    expect(schema.properties!.id).toEqual({type: "string", description: "overridden"});
    expect(schema.required).toEqual(["name", "id"]);
  });

  it("should suffix colliding component names", () => {
    expect(registry.register(FirstShared)).toBe("Shared");
    expect(registry.register(SecondShared)).toBe("Shared1");
  });

  it("should warn about models without decorated properties", () => {
    expect(registry.register(EmptyModel)).toBe("EmptyModel");
    expect(warnings[0]).toContain("no @ApiProperty decorated properties");
  });

  it("should warn about unresolvable property types", () => {
    class Broken {
      @ApiProperty()
      value: any;
    }
    registry.register(Broken);
    expect(warnings.some(message => message.indexOf("Broken.value") === 0)).toBe(true);
  });

  it("should add and query components", () => {
    expect(registry.has("ErrorResponse")).toBe(false);
    registry.addComponent("ErrorResponse", {type: "object"});
    registry.addComponent("ErrorResponse", {type: "string"});
    expect(registry.has("ErrorResponse")).toBe(true);
    expect(registry.getSchemas().ErrorResponse).toEqual({type: "object"});
  });

  it("should fall back to Model for anonymous classes", () => {
    const Anonymous = (() => class {
    })();
    expect(registry.register(Anonymous)).toBe("Model");
  });
});
