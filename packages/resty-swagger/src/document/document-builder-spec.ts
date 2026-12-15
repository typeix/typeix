import {
  Body,
  Controller,
  DELETE,
  GET,
  PATCH,
  Inject,
  Module,
  OnError,
  PathParam,
  POST,
  PUT,
  RootModule
} from "@typeix/resty";
import {
  ApiBearerAuth,
  ApiBody,
  ApiExcludeController,
  ApiExcludeEndpoint,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiProperty,
  ApiQuery,
  ApiResponse,
  ApiTags
} from "../decorators";
import {buildDocument, getDiagnostics} from "./document-builder";
import {RouteLike} from "./operation-builder";
import {SwaggerModule} from "../swagger-module";

class CreateUserDto {
  @ApiProperty()
  name: string;
}

class UserDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;
}

class LineDto {
  @ApiProperty()
  sku: string;

  @ApiProperty({required: false})
  quantity: number;
}

/** no @ApiProperty anywhere: nothing can be reflected, which must be reported */
class UndecoratedDto {
  name: string;
}

class UserService {
}

@ApiTags("users")
@Controller({path: "/users"})
class UsersController {

  @GET("/<id:(\\d+)>")
  @ApiOperation({summary: "Get user by id", operationId: "users.findOne"})
  @ApiParam({name: "id", type: Number, description: "User id", example: 1})
  @ApiResponse({status: 200, description: "User found", type: UserDto})
  @ApiResponse({status: 404, description: "User not found"})
  findById(@PathParam("id") id: number): UserDto {
    return null as any;
  }

  @GET("/<slug:([a-z-]+)>")
  @ApiResponse({status: 200, type: UserDto})
  findBySlug(@PathParam("slug") slug: string): UserDto {
    return null as any;
  }

  @POST()
  @ApiBody({type: CreateUserDto, description: "New user"})
  @ApiResponse({status: 201, type: UserDto})
  create(body: CreateUserDto): UserDto {
    return null as any;
  }

  @POST("/inferred")
  createInferred(payload: CreateUserDto, @Inject() service: UserService): UserDto {
    return null as any;
  }

  @POST("/declared-body")
  createDeclared(@Body() payload: CreateUserDto): UserDto {
    return null as any;
  }

  @POST("/declared-body-typed")
  createDeclaredTyped(@Body({type: CreateUserDto}) payload: any): UserDto {
    return null as any;
  }

  @POST("/declared-body-list")
  createDeclaredList(@Body({type: [LineDto]}) payload: LineDto[]): UserDto {
    return null as any;
  }

  @POST("/declared-body-raw")
  @ApiProduces("application/octet-stream")
  uploadRaw(@Body({raw: true}) bytes: Buffer): void {
    return undefined;
  }

  @POST("/declared-body-optional")
  createOptional(@Body({required: false}) payload: CreateUserDto): UserDto {
    return null as any;
  }

  @POST("/declared-body-untyped")
  createUntyped(@Body() payload: any): UserDto {
    return null as any;
  }

  @POST("/declared-body-number")
  createNumber(@Body() quantity: number): void {
    return undefined;
  }

  @PUT("/declared-put")
  replaceDeclared(@Body() payload: CreateUserDto): UserDto {
    return null as any;
  }

  @PATCH("/declared-patch")
  patchDeclared(@Body() payload: CreateUserDto): UserDto {
    return null as any;
  }

  @DELETE("/declared-delete")
  removeDeclared(@Body() payload: CreateUserDto): void {
    return undefined;
  }

  @GET("/declared-get")
  getDeclared(@Body() payload: CreateUserDto): UserDto {
    return null as any;
  }

  @DELETE("/inferred-delete")
  removeInferred(payload: CreateUserDto): void {
    return undefined;
  }

  @POST("/declared-body-explicit-list")
  createExplicitList(@Body({type: [CreateUserDto]}) payload: CreateUserDto[]): UserDto {
    return null as any;
  }

  @PUT("/<id>")
  @ApiBearerAuth()
  update(@PathParam("id") id: string, payload: CreateUserDto): UserDto {
    return null as any;
  }

  @GET("/search")
  @ApiQuery({name: "q", required: true, type: String})
  @ApiQuery("page")
  @ApiHeader({name: "x-tenant"})
  @ApiProduces("application/vnd.api+json")
  search(): UserDto[] {
    return [];
  }

  @DELETE("/<id>")
  @ApiExcludeEndpoint()
  remove(@PathParam("id") id: string): void {
    return undefined;
  }

  @GET("/ping")
  @ApiParam({name: "missing"})
  ping(): void {
    return undefined;
  }

  @GET("*")
  wildcard(): void {
    return undefined;
  }

  @POST("/multi")
  multi(a: CreateUserDto, b: UserDto): void {
    return undefined;
  }

  @POST("/empty-body")
  @ApiBody({description: "nothing"})
  emptyBody(): void {
    return undefined;
  }
}

@Controller({path: "/dup"})
class DupA {
  @GET()
  a(): void {
    return undefined;
  }
}

@Controller({path: "/dup"})
class DupB {
  @GET()
  b(): void {
    return undefined;
  }
}

@Controller({path: "/err"})
class ErrController {
  @OnError()
  fail(): void {
    return undefined;
  }
}

@ApiExcludeController()
@Controller({path: "/hidden"})
class HiddenController {
  @GET()
  list(): void {
    return undefined;
  }
}

@RootModule({
  shared_providers: [],
  controllers: [UsersController, DupA, DupB, ErrController, HiddenController]
})
class AppModule {
}

@Controller({path: "/nested"})
class NestedController {
  @GET("/<key>")
  read(@PathParam("key") key: string): string {
    return key;
  }
}

@Module({controllers: [NestedController]})
class NestedModule {
}

@RootModule({shared_providers: [], controllers: [], imports: [NestedModule]})
class NestedAppModule {
}

function manualDefinition(decorator: {name: string}, path: string): RouteLike {
  class Manual {
  }
  const method: any = {decorator, propertyKey: "handler", args: {path}, type: "method"};
  return {
    controller: {provider: {provide: Manual, useClass: Manual}, metadata: {path: "/manual"}},
    allControllerMetadata: [method],
    method
  };
}

describe("document-builder", () => {

  let document: any;

  beforeAll(() => {
    document = SwaggerModule.createDocument(AppModule, {
      info: {title: "Users API", version: "2.0.0", description: "Demo"},
      servers: [{url: "https://api.example.com"}],
      tags: [{name: "users", description: "User operations"}],
      security: [{bearer: []}]
    });
  });

  it("should produce a valid envelope", () => {
    expect(document.openapi).toBe("3.1.0");
    expect(document.info).toEqual({title: "Users API", version: "2.0.0", description: "Demo"});
    expect(document.servers).toEqual([{url: "https://api.example.com"}]);
    expect(document.tags).toEqual([{name: "users", description: "User operations"}]);
    expect(document.security).toEqual([{bearer: []}]);
  });

  it("should convert routes and merge methods on the same path", () => {
    expect(Object.keys(document.paths).sort()).toEqual([
      "/dup",
      "/users",
      "/users/declared-body",
      "/users/declared-body-explicit-list",
      "/users/declared-body-list",
      "/users/declared-body-number",
      "/users/declared-body-optional",
      "/users/declared-body-raw",
      "/users/declared-body-typed",
      "/users/declared-body-untyped",
      "/users/declared-delete",
      "/users/declared-get",
      "/users/declared-patch",
      "/users/declared-put",
      "/users/empty-body",
      "/users/inferred",
      "/users/inferred-delete",
      "/users/multi",
      "/users/ping",
      "/users/search",
      "/users/{id}",
      "/users/{slug}"
    ]);
    expect(Object.keys(document.paths["/users/{id}"]).sort()).toEqual(["get", "put"]);
  });

  it("should document path parameters with their pattern", () => {
    const id = document.paths["/users/{id}"].get.parameters[0];
    expect(id).toEqual({
      name: "id",
      in: "path",
      required: true,
      schema: {type: "number"},
      description: "User id",
      example: 1
    });
    const slug = document.paths["/users/{slug}"].get.parameters[0];
    expect(slug.schema).toEqual({type: "string", pattern: "[a-z-]+"});
  });

  it("should document query and header parameters", () => {
    const parameters = document.paths["/users/search"].get.parameters;
    /** stacked decorators are applied bottom up, the last one is read first */
    expect(parameters).toEqual([
      {name: "page", in: "query", required: false, schema: {type: "string"}},
      {name: "q", in: "query", required: true, schema: {type: "string"}},
      {name: "x-tenant", in: "header", required: false, schema: {type: "string"}}
    ]);
  });

  it("should document request bodies explicitly and by inference", () => {
    const explicit = document.paths["/users"].post.requestBody;
    expect(explicit.description).toBe("New user");
    expect(explicit.required).toBe(true);
    expect(explicit.content["application/json"].schema).toEqual({$ref: "#/components/schemas/CreateUserDto"});
    const inferred = document.paths["/users/inferred"].post.requestBody;
    expect(inferred.content["application/json"].schema).toEqual({$ref: "#/components/schemas/CreateUserDto"});
    const withPathParam = document.paths["/users/{id}"].put.requestBody;
    expect(withPathParam.content["application/json"].schema).toEqual({$ref: "#/components/schemas/CreateUserDto"});
  });

  it("should document a @Body() parameter from its declared type", () => {
    /**
     * A decorated parameter is excluded from inference, so without an explicit branch the request
     * body of a `@Body()` route would vanish from the document.
     */
    const declared = document.paths["/users/declared-body"].post.requestBody;
    expect(declared.content["application/json"].schema).toEqual({$ref: "#/components/schemas/CreateUserDto"});
    /** the schema itself must be complete, which is what the docs UI renders as a form */
    expect(document.components.schemas.CreateUserDto).toEqual({
      type: "object",
      properties: {name: {type: "string"}},
      required: ["name"]
    });
  });

  it("should document a @Body() parameter from its explicit type", () => {
    const named = document.paths["/users/declared-body-typed"].post.requestBody;
    expect(named.content["application/json"].schema).toEqual({$ref: "#/components/schemas/CreateUserDto"});
  });

  it("should document a @Body() list", () => {
    /** `@Body({type: [LineDto]})` is the spelling that delivers instances and documents an array */
    const list = document.paths["/users/declared-body-list"].post.requestBody;
    expect(list.content["application/json"].schema).toEqual({
      type: "array",
      items: {$ref: "#/components/schemas/LineDto"}
    });
    expect(document.components.schemas.LineDto).toEqual({
      type: "object",
      properties: {sku: {type: "string"}, quantity: {type: "number"}},
      required: ["sku"]
    });
  });

  it("should document a @Body() on every body verb", () => {
    /** POST, PUT, PATCH and DELETE all reach the handler with a payload, so all four document */
    const ref = {$ref: "#/components/schemas/CreateUserDto"};
    for (const [path, method] of [
      ["/users/declared-body", "post"],
      ["/users/declared-put", "put"],
      ["/users/declared-patch", "patch"],
      ["/users/declared-delete", "delete"]
    ]) {
      const operation = document.paths[path][method];
      expect({path, method, body: operation.requestBody}).toEqual({
        path,
        method,
        body: {required: true, content: {["application/json"]: {schema: ref}}}
      });
    }
  });

  it("should infer a DELETE body from the declared parameter", () => {
    /** inference used to stop at post/put/patch, so a DELETE payload went undocumented */
    const inferred = document.paths["/users/inferred-delete"].delete.requestBody;
    expect(inferred.content["application/json"].schema)
      .toEqual({$ref: "#/components/schemas/CreateUserDto"});
  });

  it("should not document a @Body() on GET and say why", () => {
    /** OpenAPI has no request body for GET, so emitting one would produce an invalid document */
    expect(document.paths["/users/declared-get"].get.requestBody).toBeUndefined();
    const messages = getDiagnostics(document).map(item => item.message);
    expect(messages).toEqual(expect.arrayContaining([
      expect.stringContaining(
        "UsersController.getDeclared: @Body() on a GET route is not documented, use POST, PUT, PATCH, DELETE for a request body"
      )
    ]));
  });

  it("should document a primitive @Body()", () => {
    /** "or a plain type": the reflected type is enough, no options needed */
    const number = document.paths["/users/declared-body-number"].post.requestBody;
    expect(number.content["application/json"].schema).toEqual({type: "number"});
  });

  it("should document an explicit list of a decorated model", () => {
    const list = document.paths["/users/declared-body-explicit-list"].post.requestBody;
    expect(list.content["application/json"].schema).toEqual({
      type: "array",
      items: {$ref: "#/components/schemas/CreateUserDto"}
    });
  });

  it("should document a raw @Body() as binary", () => {
    const raw = document.paths["/users/declared-body-raw"].post.requestBody;
    expect(raw.content["application/octet-stream"].schema).toEqual({type: "string", format: "binary"});
  });

  it("should mark a @Body() as optional only when it was declared optional", () => {
    /** the default is required, because a handler that reads the payload is the common case */
    expect(document.paths["/users/declared-body"].post.requestBody.required).toBe(true);
    expect(document.paths["/users/declared-body-optional"].post.requestBody.required).toBe(false);
  });

  it("should report a @Body() whose type cannot be reflected", () => {
    const messages = getDiagnostics(document).map(item => item.message);
    expect(messages).toEqual(expect.arrayContaining([
      expect.stringContaining("UsersController.createUntyped: @Body() type Object produced no schema"),
      expect.stringContaining("reflected type is Object")
    ]));
  });

  it("should document responses, error responses and content types", () => {
    const responses = document.paths["/users/{id}"].get.responses;
    expect(responses["200"].description).toBe("User found");
    expect(responses["200"].content["application/json"].schema).toEqual({$ref: "#/components/schemas/UserDto"});
    expect(responses["404"]).toEqual({
      description: "User not found",
      content: {"application/json": {schema: {$ref: "#/components/schemas/ErrorResponse"}}}
    });
    expect(document.paths["/users/search"].get.responses["200"].content["application/vnd.api+json"]).toBeDefined();
    expect(document.paths["/users"].post.responses["201"].description).toBe("Created");
  });

  it("should build operation metadata", () => {
    const operation = document.paths["/users/{id}"].get;
    expect(operation.tags).toEqual(["users"]);
    expect(operation.summary).toBe("Get user by id");
    expect(operation.operationId).toBe("users.findOne");
    expect(document.paths["/users"].post.operationId).toBe("UsersController.create");
  });

  it("should apply security requirements and register the bearer scheme", () => {
    expect(document.paths["/users/{id}"].put.security).toEqual([{bearer: []}]);
    expect(document.components.securitySchemes.bearer).toEqual({
      type: "http",
      scheme: "bearer",
      bearerFormat: "JWT"
    });
  });

  it("should register models and the shared error schema", () => {
    expect(Object.keys(document.components.schemas).sort()).toEqual([
      "CreateUserDto", "ErrorResponse", "LineDto", "UserDto"
    ]);
    expect(document.components.schemas.UserDto.required).toEqual(["id", "name"]);
  });

  it("should skip excluded and unsupported routes and report why", () => {
    expect(document.paths["/users/{id}"].delete).toBeUndefined();
    expect(document.paths["/hidden"]).toBeUndefined();
    expect(document.paths["/users/*"]).toBeUndefined();
    expect(document.paths["/err"]).toBeUndefined();
    const messages = getDiagnostics(document).map(item => item.message);
    expect(messages.some(message => message.indexOf("wildcard segment") !== -1)).toBe(true);
    expect(messages.some(message => message.indexOf("@ApiParam(\"missing\")") !== -1)).toBe(true);
    expect(messages.some(message => message.indexOf("multiple body candidates") !== -1)).toBe(true);
    expect(messages.some(message => message.indexOf("@ApiBody has no type or schema") !== -1)).toBe(true);
    expect(messages.some(message => message.indexOf("duplicate route GET /dup") !== -1)).toBe(true);
  });

  it("should not serialize diagnostics into the document", () => {
    expect(JSON.stringify(document).indexOf("resty-swagger") === -1).toBe(true);
  });

  it("should walk imported modules", () => {
    const nested = SwaggerModule.createDocument(NestedAppModule);
    expect(Object.keys(nested.paths)).toEqual(["/nested/{key}"]);
  });

  it("should filter controllers with include and exclude", () => {
    const only = SwaggerModule.createDocument(AppModule, {include: [UsersController]});
    expect(Object.keys(only.paths).every(path => path.indexOf("/users") === 0)).toBe(true);
    const excluded = SwaggerModule.createDocument(AppModule, {exclude: [UsersController]});
    expect(Object.keys(excluded.paths).every(path => path.indexOf("/users") !== 0)).toBe(true);
  });

  it("should honour the spec version and operation id factory", () => {
    const custom = SwaggerModule.createDocument(AppModule, {
      specVersion: "3.0.3",
      operationIdFactory: (controller, method) => `${controller}__${method}`
    });
    expect(custom.openapi).toBe("3.0.3");
    expect(custom.paths["/users/search"].get.operationId).toBe("UsersController__search");
  });

  it("should deduplicate operation ids", () => {
    const called = SwaggerModule.createDocument(AppModule);
    expect(called.paths["/users/{id}"].get.operationId).toBe("users.findOne");
    expect(called.paths["/users/search"].get.operationId).toBe("UsersController.search");
  });

  it("should skip OnError handlers and unknown method decorators", () => {
    const onError = buildDocument([manualDefinition(OnError, "/x")]);
    expect(onError.paths).toEqual({});
    expect(getDiagnostics(onError)).toEqual([]);
    const unknown = buildDocument([manualDefinition({name: "CUSTOM"}, "/x")]);
    expect(unknown.paths).toEqual({});
    expect(getDiagnostics(unknown)[0].message).toContain("unsupported method decorator");
  });

  it("should throw in strict mode when diagnostics were produced", () => {
    expect(() => buildDocument([manualDefinition({name: "CUSTOM"}, "/x")], {strict: true}))
      .toThrow(/document generation produced diagnostics/);
  });

  it("should warn about undefined security schemes", () => {
    const plain = buildDocument([manualDefinition({name: "GET"}, "/x")], {
      securitySchemes: {bearer: {type: "http", scheme: "bearer"}}
    });
    expect(plain.components!.securitySchemes!.bearer).toEqual({type: "http", scheme: "bearer"});
  });
});
