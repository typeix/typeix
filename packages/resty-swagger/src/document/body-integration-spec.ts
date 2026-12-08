import {Body, Controller, DELETE, PATCH, POST, PUT, RootModule, fakeHttpServer, FakeServerApi} from "@typeix/resty";
import {Injectable} from "@typeix/di";
import {ApiProperty} from "../decorators";
import {SwaggerModule} from "../swagger-module";

/**
 * The document the docs UI is fed is `/docs/openapi.json`, so this spec starts a server rather than
 * inspecting the builder output: it proves the request body survives the whole path the UI reads.
 */
class CreateOrderDto {
  @ApiProperty({example: "o-1"})
  id: string;

  @ApiProperty()
  total: number;

  @ApiProperty({required: false})
  note: string;
}

@Controller({path: "/orders"})
class OrdersController {
  @POST()
  create(@Body() order: CreateOrderDto): CreateOrderDto {
    return order;
  }

  @PUT("/<id>")
  replace(@Body() order: CreateOrderDto): CreateOrderDto {
    return order;
  }

  @PATCH("/<id>")
  amend(@Body() order: CreateOrderDto): CreateOrderDto {
    return order;
  }

  @DELETE("/<id>")
  remove(@Body() order: CreateOrderDto): CreateOrderDto {
    return order;
  }
}

@RootModule({shared_providers: [], controllers: [OrdersController]})
class AppModule {
}

describe("served document with @Body()", () => {
  let app: FakeServerApi;
  let served: any;

  beforeAll(async () => {
    app = await fakeHttpServer(AppModule);
    const injector = app.getModuleInjector().getInjector(AppModule);
    const document = SwaggerModule.createDocument(AppModule, {info: {title: "Orders API", version: "1.0.0"}});
    SwaggerModule.setup("/docs", injector, document);
    const response = await app.GET("/docs/openapi.json");
    expect(response.getStatusCode()).toBe(200);
    served = JSON.parse(response.getBody().toString());
  });

  it("should serve the request body the UI renders", () => {
    const operation = served.paths["/orders"].post;
    expect(operation.requestBody).toEqual({
      required: true,
      content: {["application/json"]: {schema: {$ref: "#/components/schemas/CreateOrderDto"}}}
    });
  });

  it("should serve a complete component schema", () => {
    expect(served.components.schemas.CreateOrderDto).toEqual({
      type: "object",
      properties: {
        id: {type: "string", example: "o-1"},
        total: {type: "number"},
        note: {type: "string"}
      },
      required: ["id", "total"]
    });
  });

  it("should serve a request body for every body verb", () => {
    const ref = {$ref: "#/components/schemas/CreateOrderDto"};
    for (const method of ["put", "patch", "delete"]) {
      expect(served.paths["/orders/{id}"][method].requestBody).toEqual({
        required: true,
        content: {["application/json"]: {schema: ref}}
      });
    }
  });

  it("should keep the route callable with the documented shape", async () => {
    /** the document promises a JSON object; the handler must accept exactly that */
    const response = await app.POST("/orders", {"content-type": "application/json"},
      Buffer.from(JSON.stringify({id: "o-2", total: 5})));
    expect(response.getStatusCode()).toBe(200);
    expect(JSON.parse(response.getBody().toString())).toEqual({id: "o-2", total: 5});
  });

  it("should accept a DELETE payload, documented and delivered", async () => {
    /** what the document promises for DELETE is what the handler receives */
    const response = await app.DELETE("/orders/o-3", {"content-type": "application/json"},
      Buffer.from(JSON.stringify({id: "o-3", total: 1})));
    expect(response.getStatusCode()).toBe(200);
    expect(JSON.parse(response.getBody().toString())).toEqual({id: "o-3", total: 1});
  });
});
