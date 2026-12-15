import {createServer, get as httpGet, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {printSchema} from "graphql";
import {Controller, GET, Inject, Injectable, Module, pipeServer, RootModule} from "@typeix/resty";
import {
  Args,
  Args as ArgsDecorator,
  Context,
  Field,
  InputType,
  Mutation,
  ObjectType,
  Query,
  Resolver
} from "../decorators";
import {GraphQLModule} from "../graphql-module";
import {getGraphQLSchema, pipeGraphQL} from "./server";

class Book {
  id: string;
  title: string;
}

@Injectable()
class BookService {
  private readonly books: Array<Book> = [{id: "1", title: "Dune"}];

  list(): Array<Book> {
    return this.books;
  }

  find(id: string): Book | null {
    return this.books.find(book => book.id === id) ?? null;
  }

  add(title: string): Book {
    const book = {id: String(this.books.length + 1), title};
    this.books.push(book);
    return book;
  }
}

@ObjectType()
class BookType {
  @Field()
  id: string;

  @Field()
  title: string;
}

@InputType()
class AddBookInput {
  @Field()
  title: string;
}

@Resolver()
class BooksResolver {

  @Inject() private service: BookService;

  @Query(() => [BookType])
  books(): Array<Book> {
    return this.service.list();
  }

  @Query(() => BookType, {nullable: true})
  book(@Args("id") id: string): Book | null {
    return this.service.find(id);
  }

  @Mutation(() => BookType)
  addBook(
    @ArgsDecorator() input: AddBookInput,
    @Context() context: any
  ): Book {
    context.calls = (context.calls ?? 0) + 1;
    return this.service.add(input.title);
  }
}

@Controller({path: "/health"})
class HealthController {
  @GET()
  check(): object {
    return {status: "ok"};
  }
}

@Module({providers: [BookService, BooksResolver], controllers: [HealthController]})
class LibraryModule {
}

@RootModule({shared_providers: [], controllers: [], imports: [LibraryModule]})
class LibraryApp {
}

@RootModule({shared_providers: [], controllers: []})
class NotPipedApp {
}

interface HttpResult {
  status: number;
  body: string;
  headers: Record<string, any>;
}

function collect(response: IncomingMessage): Promise<HttpResult> {
  return new Promise(resolve => {
    const chunks: Array<Buffer> = [];
    response.on("data", chunk => chunks.push(chunk));
    response.on("end", () => resolve({
      status: response.statusCode!,
      body: Buffer.concat(chunks).toString("utf8"),
      headers: response.headers
    }));
  });
}

function get(port: number, path: string, headers: Record<string, string> = {}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const request = httpGet({port, path, headers}, response => {
      collect(response).then(resolve, reject);
    });
    request.on("error", reject);
    request.end();
  });
}

function post(port: number, path: string, payload: any): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const request = httpRequest({
      port,
      path,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(data)
      }
    }, response => {
      collect(response).then(resolve, reject);
    });
    request.on("error", reject);
    request.write(data);
    request.end();
  });
}

function listen(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise(resolve => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
}

function close(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()));
}

describe("pipeGraphQL", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;
  let moduleInjector: any;
  const contexts: Array<any> = [];

  beforeAll(async () => {
    server = createServer();
    moduleInjector = await pipeServer(server, LibraryApp);
    await pipeGraphQL(server, LibraryApp, {
      path: "/graphql",
      sdl: true,
      maxBatchSize: 5,
      contextFactory: injector => {
        const context = {injector};
        contexts.push(context);
        return context;
      }
    });
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should throw when pipeServer was not called", async () => {
    const plain = createServer();
    await expect(pipeGraphQL(plain, NotPipedApp)).rejects.toThrow(
      "Rest application server must be initialized, please use await pipeServer(server, Application) first"
    );
  });

  it("should execute a query over POST through dependency injection", async () => {
    const response = await post(port, "/graphql", {query: "{ books { id title } }"});
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(JSON.parse(response.body)).toEqual({
      data: {books: [{id: "1", title: "Dune"}]}
    });
    expect(contexts.length).toBe(1);
  });

  it("should execute a query over GET with variables", async () => {
    const response = await get(
      port,
      "/graphql?query=query($id:String!){book(id:$id){title}}&variables=" +
      encodeURIComponent(JSON.stringify({id: "1"}))
    );
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body).data).toEqual({book: {title: "Dune"}});
  });

  it("should run a mutation and keep singleton service state", async () => {
    const mutation = await post(port, "/graphql", {
      query: "mutation($title:String!){addBook(title:$title){id title}}",
      variables: {title: "Hyperion"}
    });
    expect(mutation.status).toBe(200);
    expect(JSON.parse(mutation.body).data.addBook).toEqual({id: "2", title: "Hyperion"});
    const after = await post(port, "/graphql", {query: "{ books { title } }"});
    expect(JSON.parse(after.body).data.books.map((book: any) => book.title)).toEqual(["Dune", "Hyperion"]);
  });

  it("should pass the request scoped context to resolvers", async () => {
    const count = contexts.length;
    const response = await post(port, "/graphql", {query: "{ books { id } }"});
    expect(response.status).toBe(200);
    expect(contexts.length).toBe(count + 1);
    expect(contexts[contexts.length - 1].injector).toBeDefined();
    expect(contexts[contexts.length - 1].request).toBeDefined();
  });

  it("should answer 400 for a malformed body", async () => {
    const response = await new Promise<HttpResult>((resolve, reject) => {
      const request = httpRequest({port, path: "/graphql", method: "POST"}, res => {
        collect(res).then(resolve, reject);
      });
      request.on("error", reject);
      request.write("{not json");
      request.end();
    });
    expect(response.status).toBe(400);
    expect(JSON.parse(response.body).errors[0].message).toContain("valid JSON");
  });

  it("should serve the playground for an html request", async () => {
    const response = await get(port, "/graphql", {accept: "text/html"});
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.body).toContain("<title>GraphQL</title>");
    expect(response.body).toContain("/graphql");
  });

  it("should batch operations up to the configured limit", async () => {
    const response = await post(port, "/graphql", [
      {query: "{ books { id } }"},
      {query: "{ book(id: \"1\") { title } }"}
    ]);
    expect(response.status).toBe(200);
    const body = JSON.parse(response.body);
    expect(Array.isArray(body)).toBe(true);
    expect(body.length).toBe(2);
    expect(body[1].data.book.title).toBe("Dune");
  });

  it("should reject a batch above the limit", async () => {
    const payload = new Array(6).fill({query: "{ books { id } }"});
    const response = await post(port, "/graphql", payload);
    expect(response.status).toBe(400);
    expect(JSON.parse(response.body).errors[0].message).toContain("exceeds 5");
  });

  it("should expose the sdl", async () => {
    const response = await get(port, "/graphql/schema.graphql");
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("text/plain");
    expect(response.body).toContain("type Query {");
    expect(response.body).toContain("addBook(title: String!): BookType!");
  });

  it("should keep serving rest routes on the same server", async () => {
    const response = await get(port, "/health");
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({status: "ok"});
  });

  it("should expose the runtime schema", () => {
    const schema = getGraphQLSchema(LibraryApp);
    expect(schema).toBeDefined();
    expect(Object.keys(schema!.getQueryType()!.getFields())).toEqual(["books", "book"]);
    expect(getGraphQLSchema(LibraryApp, "/unknown")).toBeUndefined();
  });

  it("should match the statically scanned schema", () => {
    const runtime = printSchema(getGraphQLSchema(LibraryApp)!);
    const statically = GraphQLModule.printSchema(LibraryApp);
    expect(runtime).toBe(statically);
  });

  it("should be idempotent for the same mount path", async () => {
    const result = await pipeGraphQL(server, LibraryApp, {path: "/graphql"});
    expect(result).toBe(moduleInjector);
    const response = await post(port, "/graphql", {query: "{ books { id } }"});
    expect(response.status).toBe(200);
  });

  it("should report diagnostics of a generated schema", () => {
    expect(GraphQLModule.getDiagnostics(getGraphQLSchema(LibraryApp)!)).toEqual([]);
  });
});
