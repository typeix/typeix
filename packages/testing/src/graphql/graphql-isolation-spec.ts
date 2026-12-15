import {createServer} from "http";
import {Module, pipeServer, RootModule} from "@typeix/resty";
import {
  Args,
  Context,
  Query,
  Resolver,
  pipeGraphQL
} from "@typeix/resty-graphql";
import {listen, closeServer, send, settle} from "../helpers/http";
import {barrier, Barrier} from "../helpers/synchronization";
import {seededRandom} from "../helpers/random";

let resolverInstances = 0;
let contextCounter = 0;
let graphqlGate: Barrier | undefined;
const seenResolvers: Array<any> = [];
const contextsByRequest: Array<any> = [];

@Resolver()
class IsolationResolver {
  readonly instanceId = ++resolverInstances;
  marker = "";

  constructor() {
    seenResolvers.push(this);
  }

  @Query(() => String)
  async isolate(
    @Args({name: "id", type: () => String}) id: string,
    @Args({name: "tenant", type: () => String, nullable: true}) tenant: string,
    @Args({name: "wait", type: () => Boolean, nullable: true}) wait: boolean
  ): Promise<string> {
    this.marker = tenant ?? "";
    if (wait === true && graphqlGate !== undefined) {
      await graphqlGate.wait();
    }
    return `${id}|${this.marker}|${this.instanceId}`;
  }

  @Query(() => String)
  withContext(@Context() context: any): string {
    context.cache.set("touched", true);
    return `${context.id}|${context.cache.size}|${context.request !== undefined}`;
  }

  @Query(() => String)
  explode(): string {
    throw new Error("resolver exploded");
  }
}

@Module({providers: [IsolationResolver], controllers: []})
class IsolationGraphQLModule {
}

@RootModule({shared_providers: [], controllers: [], imports: [IsolationGraphQLModule]})
class GraphQLApplication {
}

interface BootedGraphQL {
  server: ReturnType<typeof createServer>;
  port: number;
  moduleInjector: any;
  close(): Promise<void>;
}

async function bootGraphQL(): Promise<BootedGraphQL> {
  const server = createServer();
  const moduleInjector = await pipeServer(server, GraphQLApplication);
  await pipeGraphQL(server, GraphQLApplication, {
    path: "/graphql",
    contextFactory: () => {
      const context = {id: ++contextCounter, cache: new Map<string, any>(), request: true};
      contextsByRequest.push(context);
      return context;
    }
  });
  const port = await listen(server);
  return {server, port, moduleInjector, close: () => closeServer(server)};
}

function gql(port: number, query: string, variables?: Record<string, any>): Promise<any> {
  return send(port, {path: "/graphql", method: "POST", body: {query, variables}});
}

describe("GraphQL isolation", () => {

  beforeEach(() => {
    resolverInstances = 0;
    contextCounter = 0;
    seenResolvers.length = 0;
    contextsByRequest.length = 0;
    graphqlGate = undefined;
  });

  it("should create one request-scoped resolver instance per operation and share it across sibling fields", async () => {
    const booted = await bootGraphQL();
    const instancesBeforeRequest = seenResolvers.length;
    try {
      const response = await gql(booted.port, `
        {
          first: isolate(id: "one", tenant: "acme", wait: false)
          second: isolate(id: "two", tenant: "acme", wait: false)
        }
      `);
      expect(response.status).toBe(200);
      const [first, second] = [response.json.data.first, response.json.data.second];
      expect(first.split("|")[2]).toBe(second.split("|")[2]);
      expect(seenResolvers.length).toBe(instancesBeforeRequest + 1);
    } finally {
      await booted.close();
    }
  });

  it("should isolate concurrent GraphQL operations with request-specific tenants", async () => {
    const booted = await bootGraphQL();
    const random = seededRandom(7);
    const count = 40;
    const requests = Array.from({length: count}, (_, index) => ({
      id: `query-${index}`,
      tenant: `tenant-${Math.floor(random() * 1e6)}`
    }));
    graphqlGate = barrier(count);
    try {
      const responses = await Promise.all(requests.map(request =>
        gql(
          booted.port,
          "query ($id: String!, $tenant: String!) { isolate(id: $id, tenant: $tenant, wait: true) }",
          {id: request.id, tenant: request.tenant}
        ).then(response => ({request, response}))
      ));
      const instanceIds = new Set<string>();
      for (const {request, response} of responses) {
        expect(response.status).toBe(200);
        const [id, tenant, instanceId] = response.json.data.isolate.split("|");
        expect(id).toBe(request.id);
        expect(tenant).toBe(request.tenant);
        instanceIds.add(instanceId);
      }
      expect(instanceIds.size).toBe(count);
    } finally {
      graphqlGate = undefined;
      await booted.close();
    }
  });

  it("should give each concurrent operation a fresh context object", async () => {
    const booted = await bootGraphQL();
    try {
      const responses = await Promise.all(Array.from({length: 20}, () =>
        gql(booted.port, "{ withContext }")
      ));
      const contextIds = new Set<string>();
      for (const response of responses) {
        expect(response.status).toBe(200);
        const [contextId, cacheSize, hasRequest] = response.json.data.withContext.split("|");
        contextIds.add(contextId);
        expect(cacheSize).toBe("1");
        expect(hasRequest).toBe("true");
      }
      expect(contextIds.size).toBe(20);
      expect(contextsByRequest.length).toBe(20);
    } finally {
      await booted.close();
    }
  });

  it("should detach and destroy the request child injector after each operation", async () => {
    const booted = await bootGraphQL();
    try {
      const parent = booted.moduleInjector.getInjector(IsolationGraphQLModule);
      const baseline = parent.getChildren().length;
      const response = await gql(booted.port, "{ isolate(id: \"a\", tenant: \"t\", wait: false) }");
      expect(response.status).toBe(200);
      await settle(20);
      expect(parent.getChildren().length).toBe(baseline);
    } finally {
      await booted.close();
    }
  });

  it("should isolate a resolver failure and keep serving later operations", async () => {
    const booted = await bootGraphQL();
    try {
      const [failed, ok] = await Promise.all([
        gql(booted.port, "{ explode }"),
        gql(booted.port, "{ isolate(id: \"ok\", tenant: \"healthy\", wait: false) }")
      ]);
      expect(failed.status).toBe(200);
      expect(failed.json.errors).toBeDefined();
      expect(failed.json.errors[0].message).toContain("resolver exploded");
      expect(ok.status).toBe(200);
      expect(ok.json.data.isolate).toBe("ok|healthy|" + ok.json.data.isolate.split("|")[2]);

      const after = await gql(booted.port, "{ isolate(id: \"after\", tenant: \"still-working\", wait: false) }");
      expect(after.status).toBe(200);
      expect(after.json.data.isolate.startsWith("after|still-working|")).toBe(true);
    } finally {
      await booted.close();
    }
  });

  it("should share no resolver state between sequential operations", async () => {
    const booted = await bootGraphQL();
    try {
      const first = await gql(booted.port, "{ isolate(id: \"first\", tenant: \"a\", wait: false) }");
      const second = await gql(booted.port, "{ isolate(id: \"second\", tenant: \"b\", wait: false) }");
      const firstId = first.json.data.isolate.split("|")[2];
      const secondId = second.json.data.isolate.split("|")[2];
      expect(firstId).not.toBe(secondId);
    } finally {
      await booted.close();
    }
  });

  it("should keep the module singleton service alive across operations", async () => {
    @Resolver(undefined, {scope: "singleton"})
    class SingletonResolver {
      readonly id = Symbol("single");

      @Query(() => String)
      singletonId(): string {
        return String(this.id);
      }
    }

    @Module({providers: [IsolationResolver, SingletonResolver], controllers: []})
    class MixedModule {
    }

    @RootModule({shared_providers: [], controllers: [], imports: [MixedModule]})
    class MixedApplication {
    }

    const server = createServer();
    await pipeServer(server, MixedApplication);
    await pipeGraphQL(server, MixedApplication, {path: "/graphql"});
    const port = await listen(server);
    try {
      const first = await gql(port, "{ singletonId }");
      const second = await gql(port, "{ singletonId }");
      expect(first.json.data.singletonId).toBe(second.json.data.singletonId);
    } finally {
      await closeServer(server);
    }
  });
});
