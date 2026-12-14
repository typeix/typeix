<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# @typeix/resty-swagger

[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

OpenAPI 3.1 document generation and Swagger UI for the [resty](../resty) framework.

The document is generated from the routes `pipeServer` actually registered, so it cannot drift from the
router, and document generation never mutates decorator metadata used by dependency injection.

## Requirements

- Node.js `^26.0.0`
- `@typeix/resty` `^9.0.0`

## Install

```bash
npm i @typeix/resty-swagger
```

## Quick start

```ts
import {createServer} from "http";
import {pipeServer, Controller, GET, POST, Inject, PathParam, RootModule} from "@typeix/resty";
import {
  SwaggerConfiguration, pipeSwagger, ApiProperty, ApiResponse, ApiTags, ApiOperation
} from "@typeix/resty-swagger";

class UserDto {
  @ApiProperty({example: "u-1"})
  id: string;

  @ApiProperty()
  name: string;
}

@ApiTags("users")
@Controller({path: "/users"})
class UsersController {
  @GET("/<id:(\\d+)>")
  @ApiOperation({summary: "Get a user"})
  @ApiResponse({status: 200, type: UserDto})
  @ApiResponse({status: 404, description: "Not found"})
  findById(@PathParam("id") id: number): UserDto {
    return null;
  }
}

@SwaggerConfiguration({
  path: "/docs",
  info: {title: "Users API", version: "1.0.0"}
})
@RootModule({shared_providers: [], controllers: [UsersController]})
class Application {
}

async function bootstrap() {
  const server = createServer();
  await pipeServer(server, Application);
  await pipeSwagger(server, Application);
  server.listen(8080);
}
```

`pipeSwagger` must be called after `pipeServer`, it reads the module injector that `pipeServer` stored on the
root module class, exactly like `pipeWebSocket` does.

| Route | Content |
|---|---|
| `GET /docs` | documentation page |
| `GET /docs/openapi.json` | OpenAPI document |
| `GET /docs/openapi.yaml` | same document as YAML, with `yaml: true` |

## Decorators

The `@Api*` decorators are metadata only, they never change runtime behavior. `@SwaggerConfiguration` is the
exception: `pipeSwagger` reads it when it builds the document.

### Configuration

| Decorator | Level | Purpose |
|---|---|---|
| `@SwaggerConfiguration({…})` | root module | document and ui configuration |

### Operations

| Decorator | Level | Purpose |
|---|---|---|
| `@ApiTags("users")` | class | group operations, defaults to the controller name |
| `@ApiOperation({summary, description, operationId, deprecated, tags})` | method | operation documentation |
| `@ApiExcludeEndpoint()` | method | hide a route |
| `@ApiExcludeController()` | class | hide all routes of a controller |

### Parameters

| Decorator | Purpose |
|---|---|
| `@ApiParam({name, type, description, example, pattern})` or `@ApiParam("id")` | path parameter |
| `@ApiQuery({name, required, type, enum, example})` or `@ApiQuery("page")` | query parameter |
| `@ApiHeader({name, required, type})` | header parameter |
| `@ApiBody({type, required, description, example})` | request body |

Path parameters are always documented, the name is taken from the route template.
Header parameters must be declared with `@ApiHeader`: parameter names are erased at runtime.
Query parameters are documented either with `@ApiQuery` or from resty's `@Query()` / `@QuerySchema()` declaration.

### Query parameters from `@Query()`

A handler that takes a query object through resty's `@Query()` or `@QuerySchema()` gets its query parameters derived
from the declaration — no `@ApiQuery` needed:

```ts
const ListOrders = z.object({page: z.coerce.number().int(), q: z.string().optional()});

@GET("/orders")
list(@QuerySchema(ListOrders) query: z.infer<typeof ListOrders>): Promise<Order[]> {
  return this.orders.list(query);
}
```

An object schema is expanded into one OpenAPI query parameter per property, `required` taken from the schema's
`required` list:

| Declaration | Documented query parameters |
|---|---|
| `@QuerySchema(schema)` | one parameter per property of the schema |
| `@Query({schema})` | same |
| `@Query({type: FilterDto})` or `@Query() filter: FilterDto` | one parameter per property of the resolved model |

A schema or type that declares no object properties produces no parameters and emits a diagnostic. Conversion uses an
inline `~standard.jsonSchema.input` when the validator exposes one, otherwise the schema's `toJSONSchema()` or the
optional `zod` package's `toJSONSchema`. When no conversion is available the query is not documented and a diagnostic
explains why. `@ApiQuery` for the same name wins over an inferred parameter.

### Body from `@Body()`

A handler that takes its payload through resty's `@Body()` needs no `@ApiBody`: the parameter already
names the type, so the document, the docs UI and the decoded value all come from one declaration.

```ts
@POST("/users")
create(@Body() user: CreateUserDto): UserDto {
  return this.users.create(user);
}
```

| Declaration | Documented request body |
|---|---|
| `@Body() user: CreateUserDto` | `$ref` to `CreateUserDto`, `required: true` |
| `@Body({type: CreateUserDto}) user: any` | same, for an interface or `any` parameter |
| `@Body({type: [LineDto]}) lines: LineDto[]` | array of `LineDto` |
| `@Body() quantity: number` | `{type: "number"}` |
| `@Body({raw: true}) bytes: Buffer` | `application/octet-stream`, `{type: "string", format: "binary"}` |
| `@Body({required: false}) user: CreateUserDto` | `required: false` |
| `@BodySchema(schema)` or `@Body({schema})` | JSON Schema converted from the Standard Schema |

`@ApiBody` still wins when present, so an existing annotation is unaffected.

A Standard Schema body is converted with an inline `~standard.jsonSchema.input` when the validator exposes one,
otherwise the schema's `toJSONSchema()` or the optional `zod` package's `toJSONSchema`. When no conversion is available
the generator warns and falls back to the declared type (or emits no body if there is none). `zod` is never a required
dependency of the package.

The same rule covers every body verb — `POST`, `PUT`, `PATCH` and `DELETE`, declared or inferred. A `@Body()` on a
`GET`/`HEAD` is not documented, because OpenAPI has no request body there, and the generator reports why instead of
emitting a document a validator rejects.

A `CreateUserDto` describes itself through `@ApiProperty`, exactly like a response model — a class with
no decorated property cannot be reflected at runtime, and the generator reports
`<Controller>.<method>: @Body() type X produced no schema` instead of emitting an empty object.

### Responses

| Decorator | Purpose |
|---|---|
| `@ApiResponse({status, description, type, isArray, schema, example})` | repeatable per status code |
| `@ApiProduces("application/xml")` | content type override |
| `@ResponseSchema(schema)` (resty) | `200` response schema converted from a Standard Schema |

A response without type and with a `4xx`/`5xx` status references the shared `ErrorResponse` schema, which
mirrors the payload `Router#requestHandler` produces on failure.

`@Produces(...)` from resty is also honoured for the content type. When no `@ApiResponse` is declared, a resty
`@ResponseSchema()` on the method supplies the `200` schema; an explicit `@ApiResponse` still wins at the same status.

### Security

| Decorator | Purpose |
|---|---|
| `@ApiBearerAuth()` | `bearer` requirement, the http bearer scheme is registered automatically |
| `@ApiSecurity("oauth2", ["read"])` | custom requirement, the scheme must be described in `securitySchemes` |

### Models

```ts
enum Role {
  Admin,
  User
}

@ApiSchema({name: "User"})
class UserDto {
  @ApiProperty({example: "u-1", description: "Stable id"})
  id: string;

  @ApiProperty({required: false})
  nickname: string;

  @ApiProperty({enum: Role, enumName: "Role"})
  role: Role;

  @ApiProperty({type: () => [PostDto]})
  posts: PostDto[];

  @ApiHideProperty()
  password: string;
}
```

`type: () => Dto` is lazy and used to break circular imports. It is required for interfaces, unions,
generics and arrays of models, because TypeScript erases those types at runtime.

Every unknown option (`minLength`, `format`, `additionalProperties`, ...) is copied into the property schema.

## Configuration on the root module

Document and ui configuration is declared on the root module with `@SwaggerConfiguration`, the same way
`@GraphQLConfiguration`, `@GrpcConfiguration` and `@StompConfiguration` declare theirs:

```ts
@SwaggerConfiguration({
  path: "/docs",
  info: {title: "Users API", version: "1.0.0"},
  securitySchemes: {bearerAuth: {type: "http", scheme: "bearer", bearerFormat: "JWT"}}
})
@RootModule({shared_providers: [], controllers: [UsersController]})
class Application {
}

await pipeServer(server, Application);
await pipeSwagger(server, Application);
```

The decorator belongs on the class passed to **both** `pipeServer` and `pipeSwagger`. On a feature module it has no
effect, because `pipeSwagger` only reads the root module.

Values are validated when the class is defined:

```
@SwaggerConfiguration: ui must be one of swagger, scalar, redoc, none, received "slides"
@SwaggerConfiguration: servers[0] must be an object with a non empty url
@SwaggerConfiguration: exclude[0] must be a controller class, received "nope"
```

### The third argument

`pipeSwagger(server, Class, config)` still takes a configuration object. It is merged **over** the decorator and wins
per key, with two exceptions that make the merge useful rather than lossy:

- **`info` and `securitySchemes` merge one key at a time.** An argument that sets only `info.version` keeps the
  declared `title`; a scheme the argument never mentions survives.
- **Arrays are replaced whole.** `servers`, `tags`, `security`, `include` and `exclude` keep their content as the
  point: a declared server list paired with an explicit one would serve half of each.

```ts
/** keeps the declared title, replaces the version, keeps bearerAuth */
await pipeSwagger(server, Application, {info: {version: "2.0.0"}});
```

| Function | Purpose |
|---|---|
| `SwaggerConfiguration(config)` | declare the configuration on the root module |
| `swaggerConfigurationOf(Class)` | read what was declared, `undefined` when absent |
| `mergeSwaggerConfiguration(declared, explicit)` | combine the two, explicit wins per key |

## Options

`pipeSwagger` accepts document options and ui options in one object, and so does `@SwaggerConfiguration`:

| Option | Default | Description |
|---|---|---|
| `info` | `{title: "API", version: "1.0.0"}` | document info |
| `servers` | – | server list |
| `specVersion` | `"3.1.0"` | `"3.0.3"` for older code generators |
| `tags`, `security`, `securitySchemes` | – | document level fields |
| `include`, `exclude` | – | controller lists |
| `includePathPrefix` | – | only document routes under these path prefixes |
| `stripPathPrefix` | – | remove a prefix from documented paths |
| `operationIdFactory` | `controller.method` | operation id generator |
| `strict` | `false` | throw when diagnostics were produced |
| `includeProtocolRoutes` | `false` | include routes registered by protocol pipes, e.g. `resty-ai` and `resty-graphql` |
| `path` | `"/docs"` | mount path |
| `ui` | `"swagger"` | `"swagger"`, `"scalar"`, `"redoc"`, `"none"` |
| `cdn` | `true` | load the ui from a CDN, `false` needs `swagger-ui-dist` |
| `assets` | resolved `swagger-ui-dist` | directory with self hosted assets |
| `yaml` | `false` | serve `/openapi.yaml` |
| `title` | document title | page title |

## Interceptors and security

The `/docs` routes are registered through `createRouteHandler`, the same path an application controller takes, so
`ServerConfig.interceptors`, `@OnError` and per controller providers apply to them:

```ts
await pipeServer(server, Application, {interceptors: [AuthInterceptor]});
await pipeSwagger(server, Application);
```

An interceptor that returns a value denies the request, so the same one that protects the application routes decides
whether the documentation is public. The swagger package carries no auth options of its own; without a chain in front
of it, the documentation of a protected API is readable by anyone.

## Programmatic usage

```ts
import {SwaggerModule} from "@typeix/resty-swagger";

// build time, walks the module graph without booting the server
const document = SwaggerModule.createDocument(Application, {info: {title: "Users API", version: "1.0.0"}});
await SwaggerModule.writeDocument(document, "openapi.json");

// from a booted application
const document = SwaggerModule.createDocumentFromInjector(moduleInjector);

// custom mounting
SwaggerModule.setup("/api-docs", injector, document, {ui: "scalar"});
```

`SwaggerModule.setup` registers through `createRouteHandler` as well, so a custom mount keeps the same interceptor and
`@OnError` behaviour as `pipeSwagger`.

### Routes from other protocols

Routes mounted by protocol pipes are not controller REST routes, so they are excluded by default. Pass
`includeProtocolRoutes: true` to include the descriptors those packages registered on the shared route registry:

```ts
await pipeServer(server, Application);
await pipeAI(server, Application);
await pipeGraphQL(server, Application);
await pipeSwagger(server, Application, {path: "/docs", includeProtocolRoutes: true});
```

`@typeix/resty-ai` registers its `@Chat` and `@Complete` routes (`text/event-stream` for a streamed chat,
`application/json` for a buffered completion) and `@typeix/resty-graphql` registers its HTTP endpoints. Explicit swagger
decorators on the controller method (`@ApiOperation`, `@ApiExcludeEndpoint`, `@ApiProduces`, ...) still win over the
descriptor's hints. A descriptor at the same verb and path as an application controller route is skipped, so the
document never reports a duplicate.

A document mounted by `pipeSwagger` is rebuilt on the next request when the registry version changed — for example
when `pipeAI` or `pipeGraphQL` runs after `pipeSwagger` — without re-mounting the docs routes. The same option works
with `SwaggerModule.createDocumentFromInjector(moduleInjector, {includeProtocolRoutes: true})`; a non-booted walk
(`SwaggerModule.createDocument`) cannot see registered descriptors because no graph was built.

A build time export can run in CI to keep a published spec under version control:

```json
{
  "scripts": {
    "openapi": "ts-node -e \"import {SwaggerModule} from '@typeix/resty-swagger'; SwaggerModule.writeDocument(SwaggerModule.createDocument(require('./src/app.module').Application), 'openapi.json')\""
  }
}
```

## Multiple API versions

One HTTP server serves exactly one root module. Calling `pipeServer` twice on the same server does not work: each
call pipes its own `Router`, both listen to `request`, and the router that does not match answers 404 and ends the
response, so every request fails. Put all versions inside one module graph and use module `path` as the version.

### One application, one document

```ts
@Module({path: "/v1", controllers: [UsersV1Controller]})
class V1Module {
}

@Module({path: "/v2", controllers: [UsersV2Controller]})
class V2Module {
}

@RootModule({shared_providers: [], controllers: [], imports: [V1Module, V2Module]})
class Application {
}

await pipeServer(server, Application);
await pipeSwagger(server, Application, {path: "/docs"});
```

Routes are served as `/v1/users` and `/v2/users`, the document contains both, and Swagger UI can call both
directly. A module `path` prefixes only its own controllers, ancestor module paths do not accumulate.

Mark the old version as deprecated per operation with `@ApiOperation({deprecated: true})`, or hide it from the
combined document with `exclude: [UsersV1Controller]`.

### One document per version

`pipeSwagger` can be called once per mount path, each call builds its own document:

```ts
await pipeSwagger(server, Application, {
  path: "/docs/v1",
  include: [UsersV1Controller],
  info: {title: "Users API", version: "1.0.0"}
});
await pipeSwagger(server, Application, {
  path: "/docs/v2",
  include: [UsersV2Controller],
  info: {title: "Users API", version: "2.0.0"}
});
```

`include` filters by controller class. When the same controller is mounted under two versions, split by path
instead, `includePathPrefix` matches whole segments so `/v1` does not match `/v10`:

```ts
await pipeSwagger(server, Application, {
  path: "/docs/v1",
  includePathPrefix: "/v1",
  info: {title: "Items API", version: "1.0.0"}
});
```

### Version in the server instead of the path

To document `/users` instead of `/v2/users`, strip the prefix and move it into `servers`, which is how most public
API references are laid out:

```ts
await pipeSwagger(server, Application, {
  path: "/docs/v2",
  includePathPrefix: "/v2",
  stripPathPrefix: "/v2",
  servers: [{url: "/v2"}],
  info: {title: "Users API", version: "2.0.0"}
});
```

A `stripPathPrefix` that matches nothing is reported as a diagnostic, so a typo does not silently produce a
document with wrong paths.

## Diagnostics

A route that cannot be represented is reported, never emitted half broken:

```
[resty-swagger] warn: UsersController.create: route "*" skipped, wildcard segment is not expressible as an OpenAPI path
[resty-swagger] warn: UserDto.meta: reflected type is not resolvable, annotate it with @ApiProperty({type})
[resty-swagger] warn: duplicate route GET /dup, keeping the first definition
[resty-swagger] warn: UsersController.list: @Query() schema could not be converted to JSON Schema, query is not documented
[resty-swagger] warn: UsersController.create: @BodySchema() schema could not be converted to JSON Schema, falling back to the declared type
```

Diagnostics are attached to the document under a symbol and read with `getDiagnostics(document)`, so they are
never serialized into the spec. `strict: true` turns them into an exception, which works well as a CI gate.

## Limitations

- **Interfaces, type aliases, unions and generics are erased.** Annotate them explicitly, `design:type` is
  `Object` at runtime. This includes `import type` imports.
- **Async return types are erased to `Promise`.** Use `@ApiResponse({type: UserDto})` for `Promise<UserDto>`.
- **Query parameters need a declaration.** Parameter names are erased at runtime, so declare them with `@ApiQuery` or
  with resty's `@Query()` / `@QuerySchema()`; an undecorated query parameter is not documented.
- **Standard Schema conversion is optional.** An inline `~standard.jsonSchema.input`, a schema `toJSONSchema()` or an
  installed `zod` package is needed to convert `@BodySchema` / `@QuerySchema` / `@ResponseSchema` to JSON Schema;
  without one the generator warns rather than requiring a validator dependency.
- **Parameter documentation comes from resty declarations or `@ApiParam` / `@ApiQuery` / `@ApiHeader`.** Resty
  resolves handler arguments from the injector and reads parameter tokens, so there is no generic swagger parameter
  decorator for arbitrary tokens.
- **Regular expression and wildcard routes are skipped** with a diagnostic, they cannot be expressed as an
  OpenAPI path.

## License

MIT

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty-swagger
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
