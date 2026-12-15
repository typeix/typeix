import {GraphQLSchema} from "graphql";
import {Module, RootModule, TELEMETRY} from "@typeix/resty";
import {Args, Field, Mutation, ObjectType, Query, Resolver} from "../decorators";
import {scanResolvers} from "../resolvers/resolver-scanner";
import {buildSchema} from "../schema/schema-builder";
import {GraphQLHandlerConfig, runOperation} from "./handler";

function collector(): {spans: Array<any>; telemetry: any} {
  const spans: Array<any> = [];
  let counter = 0;
  return {
    spans,
    telemetry: {
      startSpan(name: string, options: any): any {
        const id = ++counter;
        const span: any = {
          id,
          name,
          options,
          attributes: {...(options?.attributes ?? {})},
          status: undefined,
          ended: false,
          context(): {value: {spanId: string}} {
            return {value: {spanId: `span-${id}`}};
          },
          setAttribute(key: string, value: any): void {
            span.attributes[key] = value;
          },
          recordException(): void {
            /** noop */
          },
          setStatus(status: any): void {
            span.status = status;
          },
          end(): void {
            span.ended = true;
          }
        };
        spans.push(span);
        return span;
      }
    }
  };
}

@ObjectType()
class Greeting {
  @Field()
  text: string;
}

@Resolver()
class TelemetryResolver {
  @Query(() => String)
  hello(@Args({name: "name", type: () => String, nullable: true}) name: string): string {
    return `Hello ${name ?? "world"}`;
  }

  @Query(() => Greeting)
  greeting(): Greeting {
    return {text: "hi"};
  }

  @Mutation(() => Greeting)
  rename(@Args({name: "text", type: () => String, nullable: true}) text: string): Greeting {
    return {text: text ?? "renamed"};
  }
}

@Module({providers: [TelemetryResolver], controllers: []})
class TelemetryModule {
}

@RootModule({shared_providers: [], controllers: [], imports: [TelemetryModule]})
class TelemetryApp {
}

describe("graphql telemetry", () => {

  const fake = collector();
  let schema: GraphQLSchema;
  let instance: TelemetryResolver;
  let contextValue: any;
  const config: GraphQLHandlerConfig = {
    schema: undefined as any,
    introspection: true
  };
  const tokens = new Map<any, any>();

  beforeAll(() => {
    schema = buildSchema(scanResolvers(TelemetryApp)).schema;
    instance = new TelemetryResolver();
    tokens.set(TELEMETRY, fake.telemetry);
    tokens.set(TelemetryResolver, instance);
    contextValue = {
      injector: {
        has: (key: any): boolean => tokens.has(key),
        get: (key: any): any => tokens.get(key)
      }
    };
  });

  beforeEach(() => {
    fake.spans.length = 0;
  });

  function run(payload: any, method = "POST") {
    return runOperation(schema, payload, contextValue, {...config, schema}, method);
  }

  it("should create an operation span and a span per resolver field", async () => {
    const result = await run({query: "query Greet($n: String) { hello(name: $n) }", variables: {n: "Ada"}});
    expect(result.status).toBe(200);
    expect(result.body.data).toEqual({hello: "Hello Ada"});

    const operation = fake.spans.find(span => span.name === "graphql.operation Greet");
    expect(operation).toBeDefined();
    expect(operation.attributes["graphql.operation.type"]).toBe("query");
    expect(operation.attributes["graphql.operation.name"]).toBe("Greet");
    expect(operation.ended).toBe(true);

    const field = fake.spans.find(span => span.name === "graphql Query.hello");
    expect(field).toBeDefined();
    expect(field.attributes["graphql.type.name"]).toBe("Query");
    expect(field.attributes["graphql.field.name"]).toBe("hello");
    expect(field.attributes["typeix.graphql.resolver"]).toBe("TelemetryResolver");
    expect(field.options.kind).toBe("internal");
    expect(field.ended).toBe(true);
  });

  it("should use the operation type and an anonymous operation name", async () => {
    const result = await run({query: "mutation { rename(text: \"x\") { text } }"});
    expect(result.status).toBe(200);
    const operation = fake.spans.find(span => span.name.startsWith("graphql.operation"));
    expect(operation).toBeDefined();
    expect(operation.attributes["graphql.operation.type"]).toBe("mutation");
    expect(operation.attributes["graphql.operation.name"]).toBe("anonymous");
    expect(fake.spans.find(span => span.name === "graphql Mutation.rename")).toBeDefined();
  });

  it("should trace each nested resolver field", async () => {
    const result = await run({query: "{ greeting { text } }"});
    expect(result.status).toBe(200);
    expect(result.body.data).toEqual({greeting: {text: "hi"}});
    expect(fake.spans.filter(span => span.name.startsWith("graphql Query."))).toHaveLength(1);
    expect(fake.spans.find(span => span.name === "graphql Query.greeting")).toBeDefined();
  });

  it("should end the span when a resolver throws", async () => {
    const result = await run({query: "{ missingField }"});
    expect(result.status).toBe(400);
    expect(fake.spans).toHaveLength(0);
  });
});
