import {createServer} from "http";
import {Module, RootModule, pipeServer} from "@typeix/resty";
import {Context, Query, Resolver, pipeGraphQL} from "@typeix/resty-graphql";
import {
  CurrentIdentity,
  DefaultAuthenticator,
  Guard,
  IDENTITY,
  SecurityConfiguration,
  TokenChecker,
  identityOf
} from "@typeix/resty-security";
import {closeServer, listen, send} from "../helpers/http";

const authenticator = new DefaultAuthenticator()
  .add(new TokenChecker(async token => {
    if (token === "editor") {
      return identityOf({name: "ada", grants: ["ROLE_EDITOR"]});
    }
    if (token === "viewer") {
      return identityOf({name: "bob", grants: ["ROLE_VIEWER"]});
    }
    return null;
  }));

@Resolver()
class SecuredResolver {
  @Query(() => String)
  hello(@Context() context: any): string {
    const identity = context.injector.get(IDENTITY);
    return `hello:${identity.name}`;
  }

  @Query(() => String)
  @Guard("inGrant('EDITOR')")
  admin(): string {
    return "secret";
  }

  @Query(() => String)
  currentViaParam(@CurrentIdentity() identity: any): string {
    return `current:${identity?.name ?? "missing"}`;
  }
}

@Module({providers: [SecuredResolver], controllers: []})
class SecuredGraphQLModule {
}

@SecurityConfiguration({
  authenticator: {provide: DefaultAuthenticator, useFactory: () => authenticator},
  guards: guards => guards.anyRequest("identified()")
})
@RootModule({shared_providers: [], controllers: [], imports: [SecuredGraphQLModule]})
class SecuredGraphQLApplication {
}

function gql(port: number, query: string, token?: string) {
  return send(port, {
    path: "/graphql",
    method: "POST",
    headers: token === undefined ? {} : {authorization: `Bearer ${token}`},
    body: {query}
  });
}

describe("GraphQL security", () => {
  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    await pipeServer(server, SecuredGraphQLApplication);
    await pipeGraphQL(server, SecuredGraphQLApplication, {path: "/graphql"});
    port = await listen(server);
  });

  afterAll(async () => {
    await closeServer(server);
  });

  it("should protect the graphql endpoint with the global security chain", async () => {
    const anonymous = await gql(port, "{ hello }");
    expect(anonymous.status).toBe(401);
    const allowed = await gql(port, "{ hello }", "viewer");
    expect(allowed.status).toBe(200);
    expect(allowed.json.data.hello).toBe("hello:bob");
  });

  it("should currently deny a guarded resolver field even for a granted identity", async () => {
    /**
     * Finding S-3: @Guard on a resolver runs through the resolver's own injector (a child of the
     * module injector), which never receives the request IDENTITY/IDENTITY_CONTEXT, so the guard
     * evaluates the guest identity and denies a valid editor token too.
     */
    const denied = await gql(port, "{ admin }", "viewer");
    expect(denied.status).toBe(200);
    expect(denied.json.errors[0].message).toContain("Forbidden");
    const allowed = await gql(port, "{ admin }", "editor");
    expect(allowed.status).toBe(200);
    expect(allowed.json.errors[0].message).toContain("Forbidden");
  });

  it("should currently fail @CurrentIdentity on a resolver parameter as a missing provider", async () => {
    /**
     * Finding S-4: the graphql argument binder does not know @CurrentIdentity, so it falls back to
     * the declared design type (Object) and the resolver fails with "No provider Object".
     */
    const response = await gql(port, "{ currentViaParam }", "viewer");
    expect(response.status).toBe(200);
    expect(response.json.errors[0].message).toContain("No provider Object");
  });
});
