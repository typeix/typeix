import {createServer, get as httpGet, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Inject, Injectable, Module, pipeServer, RootModule} from "@typeix/resty";
import {Field, ObjectType, Query, Resolver} from "./index";
import {GraphQLConfiguration, mergeGraphQLConfiguration, graphqlConfigurationOf} from "./configuration";
import {getGraphQLSchema, pipeGraphQL} from "../server/server";

@ObjectType()
class BookType {
  @Field()
  id: string;

  @Field()
  title: string;
}

@Injectable()
class BookService {
  private readonly books: Array<BookType> = [{id: "1", title: "Dune"}];

  list(): Array<BookType> {
    return this.books;
  }
}

@Resolver()
class BooksResolver {

  @Inject() private service: BookService;

  @Query(() => [BookType])
  books(): Array<BookType> {
    return this.service.list();
  }
}

describe("@GraphQLConfiguration declaration", () => {

  it("should publish the configuration", () => {
    @GraphQLConfiguration({path: "/graphql", maxDepth: 12, maskErrors: true})
    class Application {
    }
    expect(graphqlConfigurationOf(Application)?.path).toBe("/graphql");
    expect(graphqlConfigurationOf(Application)?.maxDepth).toBe(12);
    expect(graphqlConfigurationOf(Application)?.maskErrors).toBe(true);
  });

  it("should answer undefined without the decorator", () => {
    class Bare {
    }
    expect(graphqlConfigurationOf(Bare)).toBeUndefined();
  });

  it("should copy the object", () => {
    const config = {path: "/graphql", maxDepth: 5};
    @GraphQLConfiguration(config)
    class Target {
    }
    config.path = "/late";
    config.maxDepth = 99;
    expect(graphqlConfigurationOf(Target)?.path).toBe("/graphql");
    expect(graphqlConfigurationOf(Target)?.maxDepth).toBe(5);
  });

  it("should accept an empty configuration", () => {
    @GraphQLConfiguration()
    class Target {
    }
    expect(graphqlConfigurationOf(Target)).toEqual({});
  });
});

describe("@GraphQLConfiguration validation", () => {

  it("should reject a non positive limit", () => {
    expect(() => GraphQLConfiguration({maxDepth: 0}))
      .toThrow(/maxDepth must be a positive integer, received 0/);
    expect(() => GraphQLConfiguration({maxFieldCount: -1}))
      .toThrow(/maxFieldCount must be a positive integer/);
    expect(() => GraphQLConfiguration({maxBatchSize: 1.5}))
      .toThrow(/maxBatchSize must be a positive integer/);
  });

  it("should reject an empty path", () => {
    expect(() => GraphQLConfiguration({path: ""})).toThrow(/path must be a non empty string/);
    expect(() => GraphQLConfiguration({path: 42 as any})).toThrow(/path must be a non empty string/);
  });

  it("should reject non boolean switches", () => {
    expect(() => GraphQLConfiguration({introspection: "yes"} as any)).toThrow(/introspection must be a boolean/);
    expect(() => GraphQLConfiguration({sdl: 1} as any)).toThrow(/sdl must be a boolean/);
    expect(() => GraphQLConfiguration({maskErrors: "always"} as any)).toThrow(/maskErrors must be a boolean/);
    expect(() => GraphQLConfiguration({includeExtensions: 0} as any)).toThrow(/includeExtensions must be a boolean/);
  });

  it("should reject a non object", () => {
    expect(() => GraphQLConfiguration(null as any)).toThrow(/configuration must be an object/);
  });
});

describe("mergeGraphQLConfiguration", () => {

  it("should answer an empty object when neither is given", () => {
    expect(mergeGraphQLConfiguration(undefined, undefined)).toEqual({});
  });

  it("should let the explicit configuration win per key", () => {
    const merged = mergeGraphQLConfiguration({path: "/graphql", maxDepth: 5}, {path: "/api/graphql"});
    expect(merged.path).toBe("/api/graphql");
    expect(merged.maxDepth).toBe(5);
  });

  it("should keep the declared configuration when the argument is absent", () => {
    expect(mergeGraphQLConfiguration({maxDepth: 5}, undefined)).toEqual({maxDepth: 5});
  });

  it("should replace functions whole rather than mixing two configurations", () => {
    const declaredContext = (): object => ({source: "declared"});
    const explicitContext = (): object => ({source: "explicit"});
    const merged = mergeGraphQLConfiguration({contextFactory: declaredContext}, {contextFactory: explicitContext});
    expect(merged.contextFactory).toBe(explicitContext);
  });
});

describe("@typeix/resty-graphql root barrel", () => {
  it("should resolve the configuration surface from the package root", () => {
    const root = require("../index");
    expect(typeof root.GraphQLConfiguration).toBe("function");
    expect(typeof root.graphqlConfigurationOf).toBe("function");
    expect(typeof root.mergeGraphQLConfiguration).toBe("function");
    expect(typeof root.pipeGraphQL).toBe("function");
    expect(root.GRAPHQL_CONFIGURATION).toBe("@typeix:graphql:configuration");
  });
});

interface HttpResult {
  status: number;
  body: string;
}

function post(port: number, path: string, payload: any): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const request = httpRequest({
      port,
      path,
      method: "POST",
      headers: {"content-type": "application/json", "content-length": Buffer.byteLength(data)}
    }, response => {
      const chunks: Array<Buffer> = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({status: response.statusCode!, body: Buffer.concat(chunks).toString("utf8")}));
    });
    request.on("error", reject);
    request.write(data);
    request.end();
  });
}

function get(port: number, path: string): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const request = httpGet({port, path}, response => {
      const chunks: Array<Buffer> = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({status: response.statusCode!, body: Buffer.concat(chunks).toString("utf8")}));
    });
    request.on("error", reject);
    request.end();
  });
}

describe("pipeGraphQL reads the decorator", () => {

  /**
   * The resolvers live in one feature module, shared by every case. Each case declares its own root
   * module class, because `createModuleInjector` caches the module injector on the class and
   * `pipeGraphQL` caches the mount paths per class - reusing one class would stack the routes of
   * earlier cases onto the same router.
   */
  @Module({providers: [BookService, BooksResolver], controllers: []})
  class LibraryModule {
  }

  let server: ReturnType<typeof createServer>;

  afterEach(async () => {
    if (server?.listening) {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  const serve = async (Class: Function, explicit?: any): Promise<number> => {
    server = createServer();
    await pipeServer(server, Class);
    await pipeGraphQL(server, Class, explicit);
    return new Promise(resolve => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
  };

  it("should use the declared configuration when no argument is given", async () => {
    @GraphQLConfiguration({path: "/graphql", sdl: true, maxFieldCount: 2})
    @RootModule({shared_providers: [], controllers: [], imports: [LibraryModule]})
    class Application {
    }

    const servedPort = await serve(Application);
    expect(getGraphQLSchema(Application, "/graphql")).toBeTruthy();

    /** `sdl: true` came from the decorator, so the SDL endpoint exists */
    const sdl = await get(servedPort, "/graphql/schema.graphql");
    expect(sdl.status).toBe(200);
    expect(sdl.body).toContain("type Query");

    /** `maxFieldCount: 2` came from the decorator, so a three field selection is refused */
    const refused = await post(servedPort, "/graphql", {query: "{ books { id title } }"});
    expect(refused.body).toMatch(/selects 3 fields, the maximum is 2/);
  });

  it("should let the argument override a declared key", async () => {
    @GraphQLConfiguration({path: "/graphql"})
    @RootModule({shared_providers: [], controllers: [], imports: [LibraryModule]})
    class Application {
    }

    const servedPort = await serve(Application, {path: "/api/graphql"});
    /** a GET without a query is refused with 400, so the query goes in the string */
    const mounted = await get(servedPort, "/api/graphql?query={books%20{id%20title}}");
    expect(mounted.status).toBe(200);
    expect(mounted.body).toContain("Dune");
    expect((await get(servedPort, "/graphql")).status).toBe(404);
    /** no declared limit on this class, so the plain query passes */
    expect((await post(servedPort, "/api/graphql", {query: "{ books { id title } }"})).body)
      .not.toMatch(/the maximum is/);
  });

  it("should keep the declared limit when the argument sets another key", async () => {
    @GraphQLConfiguration({path: "/graphql", maxFieldCount: 2})
    @RootModule({shared_providers: [], controllers: [], imports: [LibraryModule]})
    class Application {
    }

    const servedPort = await serve(Application, {path: "/limited"});
    /** only `path` is overridden, so the declared maxFieldCount must survive the merge */
    const refused = await post(servedPort, "/limited", {query: "{ books { id title } }"});
    expect(refused.body).toMatch(/the maximum is 2/);
  });

  it("should honour a declared introspection switch", async () => {
    @GraphQLConfiguration({path: "/graphql", introspection: false})
    @RootModule({shared_providers: [], controllers: [], imports: [LibraryModule]})
    class Application {
    }

    const servedPort = await serve(Application);
    const introspection = await post(servedPort, "/graphql", {query: "{ __schema { queryType { name } } }"});
    expect(introspection.body).toMatch(/introspection/i);
  });
});
