import {GET, POST, Controller, RootModule} from "../decorators";
import {BodySchema} from "../decorators/body-param";
import {Query, QuerySchema} from "../decorators/query-param";
import {ResponseSchema} from "../decorators/response-schema";
import {fakeHttpServer, FakeServerApi} from "../helpers";
import {isStandardSchema, validateStandardSchema} from "../schema";

function standard(validate: (value: any) => any, jsonSchema?: any): any {
  const schema: any = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate
    }
  };
  if (jsonSchema !== undefined) {
    schema["~standard"].jsonSchema = {input: jsonSchema};
  }
  return schema;
}

const bodySchema = standard(async value => {
  if (value === null || typeof value !== "object" || typeof value.name !== "string") {
    return {issues: [{message: "name is required", path: [{key: "name"}]}]};
  }
  return {value: {...value, name: value.name.toUpperCase()}};
}, {type: "object", properties: {name: {type: "string"}}, required: ["name"]});

const querySchema = standard(value => {
  const page = Number(value?.page);
  if (!Number.isFinite(page)) {
    return {issues: [{message: "page must be a number", path: [{key: "page"}]}]};
  }
  return {value: {...value, page}};
}, {type: "object", properties: {page: {type: "number"}}, required: ["page"]});

const responseSchema = standard(value => {
  if (value === null || typeof value !== "object" || value.id !== 1) {
    return {issues: [{message: "id must be 1"}]};
  }
  return {value: {...value, validated: true}};
});

@Controller({path: "/schema"})
class SchemaController {
  @POST("/body")
  body(@BodySchema(bodySchema) body: any): any {
    return body;
  }

  @POST("/body-option")
  bodyOption(@BodySchema(bodySchema, {required: true}) body: any): any {
    return body;
  }

  @GET("/query")
  query(@QuerySchema(querySchema) query: any): any {
    return query;
  }

  @GET("/numbers")
  numbers(@Query() filter: Number): any {
    return filter;
  }

  @GET("/required")
  required(@Query({required: true}) query: any): any {
    return query;
  }

  @ResponseSchema(responseSchema)
  @GET("/out")
  out(): any {
    return {id: 1};
  }

  @ResponseSchema(responseSchema)
  @GET("/bad")
  bad(): any {
    return {id: 2};
  }

  @ResponseSchema(responseSchema, {enabled: false})
  @GET("/disabled")
  disabled(): any {
    return {id: 2};
  }

  @ResponseSchema(responseSchema)
  @GET("/web")
  web(): any {
    return new Response("streamed", {status: 200});
  }
}

@RootModule({shared_providers: [], controllers: [SchemaController]})
class SchemaApp {
}

describe("Standard Schema decorators", () => {

  let app: FakeServerApi;

  beforeAll(async () => {
    app = await fakeHttpServer(SchemaApp);
  });

  it("should validate and transform the body, returning to the handler", async () => {
    const response = await app.POST("/schema/body", {"content-type": "application/json"}, JSON.stringify({name: "ada"}));
    expect(response.getStatusCode()).toBe(200);
    expect(JSON.parse(response.getBody().toString())).toEqual({name: "ADA"});
  });

  it("should report body schema issues as a 400 with structured issues", async () => {
    const response = await app.POST("/schema/body", {"content-type": "application/json"}, JSON.stringify({}));
    expect(response.getStatusCode()).toBe(400);
    const body = JSON.parse(response.getBody().toString());
    expect(body.statusCode).toBe(400);
    expect(body.message).toContain("@Body: name: name is required");
    expect(body.issues).toEqual([{message: "name is required", path: ["name"]}]);
  });

  it("should keep the @Body decoding options next to the schema", async () => {
    const response = await app.POST("/schema/body-option", {"content-type": "application/json"}, "");
    expect(response.getStatusCode()).toBe(400);
    expect(JSON.parse(response.getBody().toString()).message).toContain("body is required");
  });

  it("should validate and transform query parameters", async () => {
    const response = await app.GET("/schema/query?page=2&q=x");
    expect(response.getStatusCode()).toBe(200);
    expect(JSON.parse(response.getBody().toString())).toEqual({page: 2, q: "x"});
  });

  it("should report query schema issues as a 400", async () => {
    const response = await app.GET("/schema/query?page=abc");
    expect(response.getStatusCode()).toBe(400);
    const body = JSON.parse(response.getBody().toString());
    expect(body.message).toContain("@Query: page: page must be a number");
    expect(body.issues).toEqual([{message: "page must be a number", path: ["page"]}]);
  });

  it("should coerce query values to the declared primitive type", async () => {
    const response = await app.GET("/schema/numbers?a=1&b=2");
    expect(JSON.parse(response.getBody().toString())).toEqual({a: 1, b: 2});
  });

  it("should refuse a required query when none was sent", async () => {
    const response = await app.GET("/schema/required");
    expect(response.getStatusCode()).toBe(400);
    expect(JSON.parse(response.getBody().toString()).message).toContain("query parameters are required");
  });

  it("should validate the handler return value and serialise the parsed output", async () => {
    const response = await app.GET("/schema/out");
    expect(response.getStatusCode()).toBe(200);
    expect(JSON.parse(response.getBody().toString())).toEqual({id: 1, validated: true});
  });

  it("should report a response schema violation as a 500 without losing @OnError semantics", async () => {
    const response = await app.GET("/schema/bad");
    expect(response.getStatusCode()).toBe(500);
    const body = JSON.parse(response.getBody().toString());
    expect(body.message).toContain("@Response: id must be 1");
    expect(body.issues).toEqual([{message: "id must be 1", path: []}]);
  });

  it("should skip validation when the decorator disables it", async () => {
    const response = await app.GET("/schema/disabled");
    expect(response.getStatusCode()).toBe(200);
    expect(JSON.parse(response.getBody().toString())).toEqual({id: 2});
  });

  it("should not validate a native web response", async () => {
    const response = await app.GET("/schema/web");
    expect(response.getStatusCode()).toBe(200);
    expect(response.getBody().toString()).toBe("streamed");
  });

  it("should expose the schema helpers", async () => {
    expect(isStandardSchema(bodySchema)).toBe(true);
    expect(isStandardSchema({})).toBe(false);
    expect(isStandardSchema(null)).toBe(false);
    await expect(validateStandardSchema({} as any, {}, "Body")).rejects.toThrow(/Standard Schema v1/);
    const throwing = standard(() => {
      throw new Error("boom");
    });
    await expect(validateStandardSchema(throwing, {}, "Body")).rejects.toThrow(/validation failed: boom/);
    const noIssues = standard(() => ({}));
    expect(await validateStandardSchema(noIssues, "raw", "Body")).toBe("raw");
  });
});
