import {RootModule} from "../decorators/module";
import {Controller} from "../decorators/controller";
import {DELETE, GET, OnError, PATCH, POST, PUT} from "../decorators/rest";
import {PathParam} from "../decorators/path-param";
import {Body} from "../decorators/body-param";
import {addRequestInterceptor, BodyAsBufferInterceptor} from "../interceptors/request";
import {Injectable} from "@typeix/di";
import {FakeServerApi, fakeHttpServer} from "../helpers/mocks";
import {getRequestBody} from "../helpers/server";
import {FakeIncomingMessage} from "../helpers/mocks";

/** a DTO with a class default the payload will not always carry */
class OrderDto {
  id: string;
  total: number;
  currency = "EUR";
}

class LineDto {
  sku: string;
}

/** a DTO whose constructor refuses to run without arguments, so it cannot be materialised */
class NeedsArgumentDto {
  constructor(id: string) {
    if (id === undefined) {
      throw new TypeError("id is required");
    }
  }
}

@Injectable()
class Pricing {
  withTax(total: number): number {
    return Math.round(total * 1.21);
  }
}

@Controller({path: "/body"})
class BodyController {
  constructor(private readonly pricing: Pricing) {
  }

  @POST("/dto")
  async dto(@Body() order: OrderDto): Promise<any> {
    return {
      isDto: order instanceof OrderDto,
      currency: order.currency,
      withTax: this.pricing.withTax(order.total),
      order
    };
  }

  @POST("/explicit-type")
  async explicit(@Body({type: OrderDto}) order: any): Promise<any> {
    return {isDto: order instanceof OrderDto, order};
  }

  @POST("/any")
  async any(@Body() value: any): Promise<any> {
    return {value};
  }

  @POST("/array")
  async array(@Body({type: LineDto}) lines: Array<LineDto>): Promise<any> {
    return {isArray: Array.isArray(lines), instances: lines.map(item => item instanceof LineDto), lines};
  }

  @POST("/array-type")
  async arrayType(@Body({type: [LineDto]}) lines: Array<LineDto>): Promise<any> {
    /** the spelling `@ApiBody({type})` also uses, so the document and the value agree */
    return {instances: lines.map(item => item instanceof LineDto), lines};
  }

  @POST("/raw")
  async raw(@Body({raw: true}) bytes: Buffer): Promise<any> {
    return {isBuffer: Buffer.isBuffer(bytes), text: bytes.toString()};
  }

  @POST("/transform")
  async transform(@Body({transform: raw => Number(raw.toString())}) value: number): Promise<any> {
    return {value, isNumber: typeof value === "number"};
  }

  @POST("/transform-throws")
  async transformThrows(@Body({transform: () => {
    throw new Error("cannot convert");
  }}) value: any): Promise<any> {
    return {value};
  }

  @POST("/validate")
  async validate(@Body({validate: (value: OrderDto) => {
    if (value.total === undefined) {
      throw new Error("total is required");
    }
  }}) order: OrderDto): Promise<any> {
    return {total: order.total};
  }

  @POST("/required")
  async required(@Body({required: true}) order: OrderDto): Promise<any> {
    return {id: order.id};
  }

  @POST("/required-raw")
  async requiredRaw(@Body({required: true, raw: true}) bytes: Buffer): Promise<any> {
    return {length: bytes.length};
  }

  @POST("/required-strict")
  async requiredStrict(@Body({required: true, contentType: ["application/json"]}) order: OrderDto): Promise<any> {
    return {id: order.id};
  }

  @OnError()
  async onError(): Promise<any> {
    errorRoute.push("error-route");
    return {handled: true};
  }

  @POST("/optional")
  async optional(@Body() value: any): Promise<any> {
    return {absent: value === undefined};
  }

  @POST("/limited")
  async limited(@Body({limit: 16}) value: any): Promise<any> {
    return {value};
  }

  @POST("/strict-type")
  async strictType(@Body({contentType: ["application/json"]}) value: any): Promise<any> {
    return {value};
  }

  @POST("/<id>/with-path")
  async withPath(@PathParam("id") id: string, @Body() order: OrderDto): Promise<any> {
    return {id, isDto: order instanceof OrderDto};
  }

  @POST("/two-bodies")
  async twoBodies(@Body() first: OrderDto, @Body() second: LineDto): Promise<any> {
    /** two parameters must not share one injector key */
    return {first: first instanceof OrderDto, second: second instanceof LineDto};
  }

  @PUT("/null")
  async nullBody(@Body() value: any): Promise<any> {
    /** `null` and `undefined` are different payloads */
    return {isNull: value === null};
  }

  @POST("/plain-text")
  async plainText(@Body() value: any): Promise<any> {
    return {value, kind: typeof value};
  }

  @GET("/ignores-body")
  async ignoresBody(): Promise<any> {
    return {ignored: true};
  }

  /** the documented pre-`@Body()` form must keep working unchanged */
  @POST("/legacy")
  @addRequestInterceptor(BodyAsBufferInterceptor)
  async legacy(@Body({raw: true}) bytes: Buffer): Promise<any> {
    return {legacy: JSON.parse(bytes.toString())};
  }
}

@Controller({path: "/verbs"})
class VerbController {
  @POST("/post")
  async post(@Body() item: OrderDto): Promise<any> {
    return {verb: "POST", currency: item.currency, total: item.total};
  }

  @PUT("/put")
  async put(@Body() item: OrderDto): Promise<any> {
    return {verb: "PUT", currency: item.currency, total: item.total};
  }

  @PATCH("/patch")
  async patch(@Body() item: OrderDto): Promise<any> {
    return {verb: "PATCH", currency: item.currency, total: item.total};
  }

  @DELETE("/delete")
  async remove(@Body() item: OrderDto): Promise<any> {
    return {verb: "DELETE", currency: item.currency, total: item.total};
  }
}

@Controller({path: "/legacy"})
class LegacyController {
  @POST("/buffer")
  @addRequestInterceptor(BodyAsBufferInterceptor)
  async buffer(bytes: Buffer): Promise<any> {
    return {parsed: JSON.parse(bytes.toString())};
  }
}

@RootModule({
  shared_providers: [Pricing],
  controllers: [BodyController, VerbController, LegacyController]
})
class BodyModule {
}

/** whether the controller's error route ran */
const errorRoute: Array<string> = [];

/** a deterministic JSON body */
function json(payload: object): Buffer {
  return Buffer.from(JSON.stringify(payload));
}

/** the content type most clients send */
const JSON_HEADERS = {"content-type": "application/json"};

describe("@Body()", () => {
  let app: FakeServerApi;

  beforeAll(async () => {
    app = await fakeHttpServer(BodyModule);
  });

  it("should deliver a DTO instance, keeping a class default the payload omitted", async () => {
    const response = await app.POST("/body/dto", JSON_HEADERS, json({id: "a", total: 100}));
    expect(response.getStatusCode()).toBe(200);
    expect(JSON.parse(response.getBody().toString())).toEqual({
      isDto: true,
      currency: "EUR",
      withTax: 121,
      order: {id: "a", total: 100, currency: "EUR"}
    });
  });

  it("should build the type named in the options", async () => {
    const response = await app.POST("/body/explicit-type", JSON_HEADERS, json({id: "b", total: 1}));
    expect(JSON.parse(response.getBody().toString()).isDto).toBe(true);
  });

  it("should deliver a plain value for an `any` parameter", async () => {
    const response = await app.POST("/body/any", JSON_HEADERS, json({nested: {a: 1}}));
    expect(JSON.parse(response.getBody().toString())).toEqual({value: {nested: {a: 1}}});
  });

  it("should build every element of an array", async () => {
    const response = await app.POST("/body/array", JSON_HEADERS, json([{sku: "a"}, {sku: "b"}]));
    expect(JSON.parse(response.getBody().toString())).toEqual({
      isArray: true,
      instances: [true, true],
      lines: [{sku: "a"}, {sku: "b"}]
    });
  });

  it("should build every element when the type is a one-element array", async () => {
    const response = await app.POST("/body/array-type", JSON_HEADERS, json([{sku: "a"}, {sku: "b"}]));
    expect(JSON.parse(response.getBody().toString())).toEqual({
      instances: [true, true],
      lines: [{sku: "a"}, {sku: "b"}]
    });
  });

  it("should answer 400 when a list type gets a single object", async () => {
    /** documenting an array and delivering an object would be a silent shape mismatch */
    const response = await app.POST("/body/array-type", JSON_HEADERS, json({sku: "a"}));
    expect(response.getStatusCode()).toBe(400);
    expect(JSON.parse(response.getBody().toString()).message).toContain("the payload is not an array");
  });

  it("should deliver raw bytes with `raw: true`", async () => {
    const response = await app.POST("/body/raw", JSON_HEADERS, json({id: "a"}));
    const body = JSON.parse(response.getBody().toString());
    expect(body.isBuffer).toBe(true);
    expect(body.text).toBe('{"id":"a"}');
  });

  it("should use a transform as the decoder", async () => {
    const response = await app.POST("/body/transform", {"content-type": "text/plain"}, Buffer.from("42"));
    expect(JSON.parse(response.getBody().toString())).toEqual({value: 42, isNumber: true});
  });

  it("should answer 400 when a transform throws", async () => {
    const response = await app.POST("/body/transform-throws", JSON_HEADERS, json({id: "a"}));
    expect(response.getStatusCode()).toBe(400);
    expect(response.getBody().toString()).toContain("transform failed: cannot convert");
  });

  it("should answer 400 when validate rejects the value", async () => {
    const response = await app.POST("/body/validate", JSON_HEADERS, json({id: "a"}));
    expect(response.getStatusCode()).toBe(400);
    expect(response.getBody().toString()).toContain("total is required");
  });

  it("should pass validate when the value is acceptable", async () => {
    const response = await app.POST("/body/validate", JSON_HEADERS, json({id: "a", total: 5}));
    expect(response.getStatusCode()).toBe(200);
    expect(JSON.parse(response.getBody().toString())).toEqual({total: 5});
  });

  it("should answer 400 for an empty body marked required", async () => {
    const response = await app.POST("/body/required", JSON_HEADERS, Buffer.alloc(0));
    expect(response.getStatusCode()).toBe(400);
    /** the exact refusal, which is what the documentation quotes */
    expect(JSON.parse(response.getBody().toString())).toEqual({
      message: "@Body: a body is required and none was sent",
      statusCode: 400
    });
  });

  it("should refuse an empty body even with raw, because required is checked first", async () => {
    /** `raw` skips the parse, not the emptiness check */
    const response = await app.POST("/body/required-raw", JSON_HEADERS, Buffer.alloc(0));
    expect(response.getStatusCode()).toBe(400);
    expect(JSON.parse(response.getBody().toString()).message)
      .toBe("@Body: a body is required and none was sent");
  });

  it("should answer 415 before 400 when the content type is already wrong", async () => {
    /** the content type is validated before the payload, so the client learns the real problem */
    const response = await app.POST("/body/required-strict", {"content-type": "text/csv"}, Buffer.alloc(0));
    expect(response.getStatusCode()).toBe(415);
    expect(JSON.parse(response.getBody().toString()).message)
      .toBe('@Body: unsupported content type "text/csv"');
  });

  it("should answer 400 for empty required even without a content type", async () => {
    const response = await app.POST("/body/required", {}, Buffer.alloc(0));
    expect(response.getStatusCode()).toBe(400);
    expect(JSON.parse(response.getBody().toString()).message)
      .toBe("@Body: a body is required and none was sent");
  });

  it("should deliver undefined for an empty body that is not required", async () => {
    const response = await app.POST("/body/optional", JSON_HEADERS, Buffer.alloc(0));
    expect(response.getStatusCode()).toBe(200);
    expect(JSON.parse(response.getBody().toString())).toEqual({absent: true});
  });

  it("should answer 400 when the payload exceeds the limit", async () => {
    const response = await app.POST("/body/limited", JSON_HEADERS, json({payload: "x".repeat(64)}));
    expect(response.getStatusCode()).toBe(400);
    expect(response.getBody().toString()).toContain("exceeds the limit of 16");
  });

  it("should answer 400 for malformed JSON, not 404", async () => {
    /** the status is the point: a raw SyntaxError is re-dispatched and surfaces as 404 */
    const response = await app.POST("/body/any", JSON_HEADERS, Buffer.from("{oops"));
    expect(response.getStatusCode()).toBe(400);
    expect(response.getBody().toString()).toContain("payload is not valid JSON");
  });

  it("should answer 415 for an unsupported explicit content type", async () => {
    const response = await app.POST("/body/strict-type", {"content-type": "text/csv"}, Buffer.from("a,b"));
    expect(response.getStatusCode()).toBe(415);
    /** the refusal is a JSON body, so the quotes are escaped on the wire */
    expect(JSON.parse(response.getBody().toString()).message).toBe('@Body: unsupported content type "text/csv"');
  });

  it("should treat an absent content type as JSON", async () => {
    /** `curl -d` sends none, and refusing it would make the decorator look broken locally */
    const response = await app.POST("/body/dto", {}, json({id: "a", total: 2}));
    expect(response.getStatusCode()).toBe(200);
    expect(JSON.parse(response.getBody().toString()).isDto).toBe(true);
  });

  it("should decode a text/plain body as a string", async () => {
    const response = await app.POST("/body/plain-text", {"content-type": "text/plain"}, Buffer.from("hello"));
    expect(JSON.parse(response.getBody().toString())).toEqual({value: "hello", kind: "string"});
  });

  it("should keep the JSON null payload distinct from an absent body", async () => {
    const response = await app.PUT("/body/null", JSON_HEADERS, Buffer.from("null"));
    expect(JSON.parse(response.getBody().toString())).toEqual({isNull: true});
  });

  it("should combine a path param and the body", async () => {
    const response = await app.POST("/body/abc/with-path", JSON_HEADERS, json({id: "abc", total: 1}));
    expect(JSON.parse(response.getBody().toString())).toEqual({id: "abc", isDto: true});
  });

  it("should give two @Body() parameters their own values", async () => {
    const response = await app.POST("/body/two-bodies", JSON_HEADERS,
      Buffer.from(JSON.stringify({id: "a", total: 1, sku: "s"})));
    expect(JSON.parse(response.getBody().toString())).toEqual({first: true, second: true});
  });

  it("should leave a route without @Body() untouched", async () => {
    const response = await app.GET("/body/ignores-body");
    expect(response.getStatusCode()).toBe(200);
  });

  it("should keep the pre-existing Buffer form working", async () => {
    const response = await app.POST("/legacy/buffer", JSON_HEADERS, json({id: "a"}));
    expect(JSON.parse(response.getBody().toString())).toEqual({parsed: {id: "a"}});
  });

  it("should run alongside BodyAsBufferInterceptor on one method", async () => {
    const response = await app.POST("/body/legacy", JSON_HEADERS, json({id: "z"}));
    expect(response.getStatusCode()).toBe(200);
    expect(JSON.parse(response.getBody().toString())).toEqual({legacy: {id: "z"}});
  });
});

describe("@Body() per http method", () => {

  let app: FakeServerApi;

  beforeAll(async () => {
    app = await fakeHttpServer(BodyModule);
  });

  /** every verb that may carry a body; the decorator itself is verb agnostic */
  const cases: Array<[string, (path: string, headers: Object, data: Buffer) => Promise<any>]> = [
    ["POST", (path, headers, data) => app.POST(path, headers, data)],
    ["PUT", (path, headers, data) => app.PUT(path, headers, data)],
    ["PATCH", (path, headers, data) => app.PATCH(path, headers, data)],
    ["DELETE", (path, headers, data) => app.DELETE(path, headers, data)]
  ];

  for (const [verb, send] of cases) {
    it(`should decode the body of a ${verb}`, async () => {
      const response = await send(`/verbs/${verb.toLowerCase()}`, JSON_HEADERS, json({id: "a", total: 4}));
      expect(response.getStatusCode()).toBe(200);
      expect(JSON.parse(response.getBody().toString())).toEqual({verb, currency: "EUR", total: 4});
    });
  }

  it("should answer 400 for a malformed DELETE payload", async () => {
    /** a status, not a 404: the same rejection path whatever the verb */
    const response = await app.DELETE("/verbs/delete", JSON_HEADERS, Buffer.from("{oops"));
    expect(response.getStatusCode()).toBe(400);
    expect(JSON.parse(response.getBody().toString()).message).toContain("payload is not valid JSON");
  });
});

describe("@Body() against a non-constructible type", () => {
  it("should answer 400 and name the class", async () => {
    @Controller({path: "/needs"})
    class NeedsController {
      @POST("/arg")
      async arg(@Body() value: NeedsArgumentDto): Promise<any> {
        return {value};
      }
    }

    @RootModule({shared_providers: [], controllers: [NeedsController]})
    class NeedsModule {
    }

    const server = await fakeHttpServer(NeedsModule);
    const response = await server.POST("/needs/arg", JSON_HEADERS, json({id: "a"}));
    expect(response.getStatusCode()).toBe(400);
    expect(response.getBody().toString()).toContain("cannot construct NeedsArgumentDto");
    expect(response.getBody().toString()).toContain("constructor that can run without arguments: id is required");
  });
});

describe("@Body() and @OnError()", () => {

  beforeEach(() => {
    errorRoute.length = 0;
  });

  it("should not re-dispatch a body failure to the error route", async () => {
    /**
     * The status is written and the refusal returned, so the handler never throws. Re-dispatching
     * would let an error route rewrite the 400 — and with no error route registered, overwrite it
     * with a 404.
     */
    const app = await fakeHttpServer(BodyModule);
    const response = await app.POST("/body/any", JSON_HEADERS, Buffer.from("{oops"));
    expect(response.getStatusCode()).toBe(400);
    expect(errorRoute).toEqual([]);
  });

  it("should keep the caller's validate message in the refusal body", async () => {
    const app = await fakeHttpServer(BodyModule);
    const response = await app.POST("/body/validate", JSON_HEADERS, json({id: "a"}));
    expect(response.getStatusCode()).toBe(400);
    expect(JSON.parse(response.getBody().toString()).message).toBe("@Body: total is required");
  });
});

describe("getRequestBody", () => {
  it("should coerce a string chunk to bytes", async () => {
    /** the fake server emits whatever the test passed; Buffer.concat rejects a string */
    const request = new FakeIncomingMessage({} as any) as any;
    request.on = (event: string, listener: any) => {
      if (event === "data") {
        listener("hello");
      }
      if (event === "end") {
        listener();
      }
      return request;
    };
    await expect(getRequestBody(request)).resolves.toEqual(Buffer.from("hello"));
  });

  it("should cache the bytes so a second read does not wait for another end event", async () => {
    /** the ERROR re-dispatch reads the same request twice */
    let ends = 0;
    const request: any = {
      on: (event: string, listener: any) => {
        if (event === "data") {
          listener(Buffer.from("cached"));
        }
        if (event === "end") {
          ends++;
          listener();
        }
        return request;
      }
    };
    const first = await getRequestBody(request);
    const second = await getRequestBody(request);
    expect(second).toBe(first);
    expect(ends).toBe(1);
  });

  it("should share one in-flight read between concurrent callers", async () => {
    let ends = 0;
    const request: any = {
      on: (event: string, listener: any) => {
        if (event === "data") {
          listener(Buffer.from("shared"));
        }
        if (event === "end") {
          ends++;
          listener();
        }
        return request;
      }
    };
    const [a, b] = await Promise.all([getRequestBody(request), getRequestBody(request)]);
    expect(a).toBe(b);
    expect(ends).toBe(1);
  });
});
