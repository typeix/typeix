import {createServer, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {
  Controller,
  GET,
  InterceptedRequest,
  pipeServer,
  RequestInterceptor,
  RootModule
} from "@typeix/resty";
import {Field, ObjectType, Query, Resolver} from "../decorators";
import {Module} from "@typeix/resty";
import {pipeGraphQL} from "./server";

@ObjectType()
class Greeting {
  @Field()
  text: string;
}

@Resolver()
class GreetingResolver {
  @Query(() => Greeting)
  greeting(): Greeting {
    return {text: "hello"};
  }
}

@Module({providers: [GreetingResolver], controllers: []})
class PipelineModule {
}

@RootModule({shared_providers: [], controllers: [], imports: [PipelineModule]})
class PipelineApp {
}

@Module({providers: [GreetingResolver], controllers: []})
class GuardedModule {
}

@RootModule({shared_providers: [], controllers: [], imports: [GuardedModule]})
class GuardedApp {
}

function post(port: number, path: string, body: any): Promise<{status: number; body: string}> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const request = httpRequest({
      port,
      path,
      method: "POST",
      headers: {"content-type": "application/json", "content-length": Buffer.byteLength(payload)}
    }, (response: IncomingMessage) => {
      const chunks: Array<Buffer> = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode!,
        body: Buffer.concat(chunks).toString("utf8")
      }));
    });
    request.on("error", reject);
    request.write(payload);
    request.end();
  });
}

function listen(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise(resolve => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
}

function close(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()));
}

describe("graphql endpoint pipeline", () => {

  const seen: Array<string> = [];
  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    class SpyInterceptor implements RequestInterceptor {
      async invoke(method: InterceptedRequest): Promise<any> {
        seen.push(`${method.route.method} ${method.route.path}`);
        return await method.handler();
      }
    }
    await pipeServer(server, PipelineApp, {interceptors: [SpyInterceptor]});
    await pipeGraphQL(server, PipelineApp, {path: "/graphql", sdl: true});
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
  });

  it("should run a global interceptor for a graphql query", async () => {
    seen.length = 0;
    const response = await post(port, "/graphql", {query: "{ greeting { text } }"});
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body).data.greeting.text).toBe("hello");
    expect(seen).toEqual(["POST /graphql"]);
  });

  it("should run a global interceptor for the sdl route", async () => {
    seen.length = 0;
    const response = await new Promise<{status: number; body: string}>((resolve, reject) => {
      const request = httpRequest({port, path: "/graphql/schema.graphql"}, response2 => {
        const chunks: Array<Buffer> = [];
        response2.on("data", chunk => chunks.push(chunk));
        response2.on("end", () => resolve({
          status: response2.statusCode!,
          body: Buffer.concat(chunks).toString("utf8")
        }));
      });
      request.on("error", reject);
      request.end();
    });
    expect(response.status).toBe(200);
    expect(response.body).toContain("type Query");
    expect(seen).toEqual(["GET /graphql/schema.graphql"]);
  });

  it("should let an interceptor deny the graphql endpoint", async () => {
    class DenyInterceptor implements RequestInterceptor {
      async invoke(): Promise<any> {
        return {message: "denied"};
      }
    }
    const guardedServer = createServer();
    await pipeServer(guardedServer, GuardedApp, {interceptors: [DenyInterceptor]});
    await pipeGraphQL(guardedServer, GuardedApp, {path: "/graphql"});
    const guardedPort = await listen(guardedServer);

    const response = await post(guardedPort, "/graphql", {query: "{ __typename }"});
    expect(JSON.parse(response.body)).toEqual({message: "denied"});
    /** the graphql handler was never reached */
    expect(response.body).not.toContain("data");
    await close(guardedServer);
  });

  it("should keep unauthenticated behaviour when no interceptor is configured", async () => {
    @RootModule({shared_providers: [], controllers: [], imports: [PipelineModule]})
    class PlainApp {
    }
    const plainServer = createServer();
    await pipeServer(plainServer, PlainApp);
    await pipeGraphQL(plainServer, PlainApp, {path: "/graphql"});
    const plainPort = await listen(plainServer);

    const response = await post(plainPort, "/graphql", {query: "{ greeting { text } }"});
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body).data.greeting.text).toBe("hello");
    await close(plainServer);
  });
});

export {Controller, GET};
