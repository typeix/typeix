import {BodySchema, Controller, GET, POST, QuerySchema, ResponseSchema, RootModule} from "@typeix/resty";
import {SwaggerModule} from "../swagger-module";
import {schemaToJsonSchema} from "../schema/standard-schema";

const orderJson = {
  type: "object",
  properties: {name: {type: "string"}},
  required: ["name"]
};
const listJson = {
  type: "object",
  properties: {page: {type: "number"}, q: {type: "string"}},
  required: ["page"]
};
const responseJson = {
  type: "object",
  properties: {id: {type: "string"}}
};

function standard(jsonSchema?: any, withMethod?: any): any {
  const schema: any = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (value: any): any => ({value})
    }
  };
  if (jsonSchema !== undefined) {
    schema["~standard"].jsonSchema = {input: jsonSchema};
  }
  if (withMethod !== undefined) {
    schema.toJSONSchema = (): any => withMethod;
  }
  return schema;
}

const orderSchema = standard(orderJson);
const listSchema = standard(listJson);
const responseSchema = standard(responseJson);

@Controller({path: "/orders"})
class OrdersController {
  @POST()
  create(@BodySchema(orderSchema) order: any): any {
    return order;
  }

  @GET()
  list(@QuerySchema(listSchema) query: any): any {
    return query;
  }

  @GET("/one")
  @ResponseSchema(responseSchema)
  one(): any {
    return {};
  }
}

@RootModule({shared_providers: [], controllers: [OrdersController]})
class OrdersApp {
}

describe("Standard Schema in OpenAPI", () => {

  it("should derive the request body schema from @BodySchema", () => {
    const document = SwaggerModule.createDocument(OrdersApp);
    expect(document.paths["/orders"].post.requestBody).toEqual({
      required: true,
      content: {["application/json"]: {schema: orderJson}}
    });
  });

  it("should expand a query schema into individual query parameters", () => {
    const document = SwaggerModule.createDocument(OrdersApp);
    const parameters = document.paths["/orders"].get.parameters!;
    expect(parameters.find((item: any) => item.name === "page")).toEqual({
      name: "page",
      in: "query",
      required: true,
      schema: {type: "number"}
    });
    expect(parameters.find((item: any) => item.name === "q")).toEqual({
      name: "q",
      in: "query",
      required: false,
      schema: {type: "string"}
    });
  });

  it("should derive the response schema from @ResponseSchema", () => {
    const document = SwaggerModule.createDocument(OrdersApp);
    expect(document.paths["/orders/one"].get.responses["200"].content!["application/json"].schema)
      .toEqual(responseJson);
  });

  it("should convert both inline jsonSchema and toJSONSchema schemas", () => {
    expect(schemaToJsonSchema(standard(orderJson))).toEqual(orderJson);
    expect(schemaToJsonSchema(standard(undefined, responseJson))).toEqual(responseJson);
    expect(schemaToJsonSchema({})).toBeUndefined();
    expect(schemaToJsonSchema(standard(undefined))).toBeUndefined();
  });
});
