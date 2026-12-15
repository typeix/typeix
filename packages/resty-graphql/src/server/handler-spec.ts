import {GraphQLSchema} from "graphql";
import {Module, RootModule} from "@typeix/resty";
import {Args, Field, Mutation, ObjectType, Query, Resolver} from "../decorators";
import {scanResolvers} from "../resolvers/resolver-scanner";
import {buildSchema} from "../schema/schema-builder";
import {formatError, GraphQLHandlerConfig, runOperation} from "./handler";

@ObjectType()
class Greeting {
  @Field()
  text: string;
}

@Resolver()
class GreetingResolver {

  @Query(() => String)
  hello(@Args({name: "name", type: () => String, nullable: true}) name: string): string {
    return `Hello ${name ?? "world"}`;
  }

  @Query(() => Greeting)
  greeting(): Greeting {
    return {text: "hi"};
  }

  @Query(() => String)
  fail(): string {
    throw new Error("boom");
  }

  @Mutation(() => Greeting)
  rename(@Args({name: "text", type: () => String, nullable: true}) text: string): Greeting {
    sideEffects.push(text ?? "renamed");
    return {text: text ?? "renamed"};
  }
}

/**
 * Side effects a GET request must never trigger
 */
const sideEffects: Array<string> = [];

@Module({providers: [GreetingResolver], controllers: []})
class GreetingModule {
}

@RootModule({shared_providers: [], controllers: [], imports: [GreetingModule]})
class GreetingApp {
}

describe("graphql handler", () => {

  let schema: GraphQLSchema;
  let instance: GreetingResolver;
  let contextValue: any;

  const config: GraphQLHandlerConfig = {
    schema: undefined as any,
    introspection: true
  };

  beforeAll(() => {
    schema = buildSchema(scanResolvers(GreetingApp)).schema;
    instance = new GreetingResolver();
    contextValue = {
      injector: {
        has: () => true,
        get: () => instance
      }
    };
  });

  function run(payload: any, overrides?: Partial<GraphQLHandlerConfig>, method = "POST") {
    return runOperation(schema, payload, contextValue, {...config, schema, ...(overrides ?? {})}, method);
  }

  it("should execute a query", async () => {
    const result = await run({query: "{ hello }"});
    expect(result.status).toBe(200);
    expect(result.body).toEqual({data: {hello: "Hello world"}});
  });

  it("should pass variables and operation name", async () => {
    const result = await run({
      query: "query Greet($n: String) { hello(name: $n) }",
      variables: {n: "Ada"},
      operationName: "Greet"
    });
    expect(result.body.data).toEqual({hello: "Hello Ada"});
  });

  it("should accept variables as a JSON string", async () => {
    const result = await run({
      query: "query ($n: String) { hello(name: $n) }",
      variables: "{\"n\":\"Grace\"}"
    });
    expect(result.body.data).toEqual({hello: "Hello Grace"});
  });

  it("should reject invalid variables JSON", async () => {
    const result = await run({query: "{ hello }", variables: "{oops"});
    expect(result.status).toBe(400);
    expect(result.body.errors[0].message).toContain("Variables must be a valid JSON object");
  });

  it("should reject a missing query string", async () => {
    const result = await run({});
    expect(result.status).toBe(400);
    expect(result.body.errors[0].message).toBe("Must provide a query string.");
  });

  it("should reject a syntax error", async () => {
    const result = await run({query: "{"});
    expect(result.status).toBe(400);
    expect(result.body.errors[0].message).toContain("Syntax Error");
    expect(result.body.errors[0].locations).toBeDefined();
    expect(result.body.data).toBeUndefined();
  });

  it("should reject an unknown field with a validation error", async () => {
    const result = await run({query: "{ nope }"});
    expect(result.status).toBe(400);
    expect(result.body.errors[0].message).toContain("Cannot query field \"nope\"");
  });

  it("should answer 200 with errors when a resolver throws", async () => {
    const result = await run({query: "{ fail }"});
    expect(result.status).toBe(200);
    /** `fail: String!` is non null, the error propagates to the root and nulls data */
    expect(result.body.data).toBeNull();
    expect(result.body.errors[0].message).toBe("boom");
    expect(result.body.errors[0].path).toEqual(["fail"]);
  });

  it("should resolve nested object fields", async () => {
    const result = await run({query: "{ greeting { text } }"});
    expect(result.body).toEqual({data: {greeting: {text: "hi"}}});
  });

  it("should allow introspection by default", async () => {
    const result = await run({query: "{ __schema { queryType { name } } }"});
    expect(result.status).toBe(200);
    expect(result.body.data.__schema.queryType.name).toBe("Query");
  });

  it("should block introspection when disabled", async () => {
    const result = await run(
      {query: "{ __schema { types { name } } }"},
      {introspection: false}
    );
    expect(result.status).toBe(400);
    expect(result.body.errors[0].message).toContain("introspection");
  });

  it("should run a mutation over POST", async () => {
    const response = await run({query: "mutation { rename(text: \"x\") { text } }"});
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({rename: {text: "x"}});
    expect(sideEffects).toEqual(["x"]);
  });

  it("should reject a mutation over GET without executing it", async () => {
    const before = sideEffects.length;
    const response = await run({query: "mutation { rename { text } }"}, undefined, "GET");
    expect(response.status).toBe(405);
    expect(response.body.errors[0].message).toContain("Method Not Allowed: mutation over GET");
    expect(response.body.data).toBeUndefined();
    expect(sideEffects.length).toBe(before);
  });

  it("should allow a query over GET", async () => {
    const response = await run({query: "{ hello }"}, undefined, "GET");
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({hello: "Hello world"});
  });

  it("should respect operationName when checking GET", async () => {
    const document = `
      query Read { hello }
      mutation Write { rename { text } }
    `;
    const read = await run({query: document, operationName: "Read"}, undefined, "GET");
    expect(read.status).toBe(200);
    const write = await run({query: document, operationName: "Write"}, undefined, "GET");
    expect(write.status).toBe(405);
  });

  it("should reject a query over the depth limit", async () => {
    const response = await run(
      {query: "{ greeting { text } }"},
      {maxDepth: 1}
    );
    expect(response.status).toBe(400);
    expect(response.body.errors[0].message).toBe("Query depth 2 exceeds the maximum of 1");
    expect(response.body.data).toBeUndefined();
  });

  it("should allow a query within the depth limit", async () => {
    const response = await run({query: "{ greeting { text } }"}, {maxDepth: 2});
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({greeting: {text: "hi"}});
  });

  it("should reject a query over the field count limit", async () => {
    const response = await run({query: "{ hello greeting { text } }"}, {maxFieldCount: 2});
    expect(response.status).toBe(400);
    expect(response.body.errors[0].message).toContain("the maximum is 2");
  });

  it("should mask a resolver error end to end", async () => {
    const response = await run({query: "{ fail }"}, {maskErrors: true});
    expect(response.status).toBe(200);
    expect(response.body.errors[0].message).toBe("Internal server error");
    expect(response.body.errors[0].path).toEqual(["fail"]);
  });

  it("should not mask a validation error end to end", async () => {
    const response = await run({query: "{ nope }"}, {maskErrors: true});
    expect(response.status).toBe(400);
    expect(response.body.errors[0].message).toContain("Cannot query field");
  });

  it("should log the real cause through onError while masking", async () => {
    const logged: Array<string> = [];
    await run({query: "{ fail }"}, {
      maskErrors: true,
      onError: error => logged.push(error.message)
    });
    expect(logged).toEqual(["boom"]);
  });

  it("should format plain errors too", () => {
    expect(formatError(new Error("x"))).toEqual({message: "x"});
    expect(formatError("x")).toEqual({message: "x"});
  });
});
