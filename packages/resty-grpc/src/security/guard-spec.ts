import {join} from "path";
import {Metadata, Server, credentials, loadPackageDefinition, status} from "@grpc/grpc-js";
import {loadSync} from "@grpc/proto-loader";
import {Inject, Injectable, RootModule} from "@typeix/resty";
import {
  DefaultAuthenticator,
  Identity,
  TokenChecker,
  identityOf
} from "@typeix/resty-security";
import {GrpcController} from "../decorators/controller";
import {Unary} from "../decorators/methods";
import {GrpcMessage, GrpcMetadataValue} from "../decorators/params";
import {GrpcConfiguration} from "../decorators/configuration";
import {DEFAULT_LOADER_OPTIONS} from "../helpers/proto";
import {buildGuard, credentialOf, guard, guardScope, guardsFrom} from "./guard";
import {CallContext} from "../interceptors/chain";
import {grpcServer, pipeGrpc, shutdownGrpc} from "../server/server";

const FIXTURES = join(__dirname, "..", "helpers", "fixtures");
const definition = loadSync([join(FIXTURES, "hello.proto")], DEFAULT_LOADER_OPTIONS);
const pkg: any = loadPackageDefinition(definition);

/** "editor" holds ROLE_EDITOR, "viewer" holds nothing */
@Injectable()
class TestAuthenticator {
  build(): DefaultAuthenticator {
    return new DefaultAuthenticator([
      new TokenChecker((token: string): Identity | null => {
        if (token === "editor") {
          return identityOf({name: "ada", grants: ["ROLE_EDITOR", "vault:write"]});
        }
        return token === "viewer" ? identityOf({name: "bo", grants: []}) : null;
      })
    ]);
  }
}

const authenticator = new TestAuthenticator().build();

@GrpcController({
  service: "hello.HelloService",
  interceptors: [guard("identified()", {authenticator})]
})
class IdentifiedController {
  @Unary()
  async sayHello(@GrpcMessage() request: {name: string}): Promise<{message: string}> {
    return {message: `Hello, ${request.name}`};
  }

  @Unary()
  async whoami(@GrpcMetadataValue("authorization") authorization: string | undefined): Promise<{message: string}> {
    return {message: authorization ?? "none"};
  }
}

@GrpcController({
  service: "hello.HelloService",
  interceptors: [guard("may('vault:write')", {authenticator})]
})
class WriteController {
  @Unary()
  async sayHello(@GrpcMessage() request: {name: string}): Promise<{message: string}> {
    return {message: `wrote ${request.name}`};
  }

  @Unary()
  async whoami(): Promise<{message: string}> {
    return {message: "write"};
  }
}

@GrpcConfiguration({protoPath: [join(FIXTURES, "hello.proto")]})
@RootModule({shared_providers: [], controllers: [IdentifiedController]})
class IdentifiedApplication {
}

@GrpcConfiguration({protoPath: [join(FIXTURES, "hello.proto")]})
@RootModule({shared_providers: [], controllers: [WriteController]})
class WriteApplication {
}

/** a rule list built the way `@SecurityConfiguration` builds it */
@GrpcController({
  service: "hello.HelloService",
  interceptors: [buildGuard(
    guards => guards.anyRequest("inGrant('EDITOR')"),
    {authenticator}
  )]
})
class RoleController {
  @Unary()
  async sayHello(): Promise<{message: string}> {
    return {message: "role"};
  }

  @Unary()
  async whoami(): Promise<{message: string}> {
    return {message: "role"};
  }
}

@GrpcConfiguration({protoPath: [join(FIXTURES, "hello.proto")]})
@RootModule({shared_providers: [], controllers: [RoleController]})
class RoleApplication {
}

function bearer(token: string): Metadata {
  const metadata = new Metadata();
  metadata.set("authorization", `Bearer ${token}`);
  return metadata;
}

function unary(client: any, method: string, request: any, metadata?: Metadata): Promise<any> {
  return new Promise((resolve, reject) => {
    const args: Array<any> = [request];
    if (metadata !== undefined) {
      args.push(metadata);
    }
    args.push((error: any, value: any) => error ? reject(error) : resolve(value));
    client[method](...args);
  });
}

async function withServer(
  Application: Function,
  body: (port: number, server: Server) => Promise<void>
): Promise<void> {
  const server = grpcServer({});
  const {port} = await pipeGrpc(server, Application);
  try {
    await body(port, server);
  } finally {
    await shutdownGrpc(server, {timeoutMs: 500});
  }
}

function clientOf(port: number): any {
  return new pkg.hello.HelloService(`127.0.0.1:${port}`, credentials.createInsecure());
}

describe("credentialOf and guardScope", () => {

  it("should strip the bearer prefix", () => {
    const context = {path: "/a/B", metadata: bearer("abc"), call: {}} as CallContext;
    expect(credentialOf(context)).toEqual({kind: "token", value: "abc"});
  });

  it("should treat a missing header as a guest", () => {
    const context = {path: "/a/B", metadata: new Metadata(), call: {}} as CallContext;
    expect(credentialOf(context)).toEqual({kind: "guest", value: ""});
  });

  it("should honour a custom header and prefix", () => {
    const metadata = new Metadata();
    metadata.set("x-token", "Token abc");
    const context = {path: "/a/B", metadata, call: {}} as CallContext;
    expect(credentialOf(context, {tokenHeader: "x-token", tokenPrefix: "Token "}))
      .toEqual({kind: "token", value: "abc"});
  });

  it("should read metadata as headers a rule can compare", () => {
    const metadata = new Metadata();
    metadata.set("X-Tenant", "acme");
    const context = {path: "/vault.VaultService/Stats", metadata, call: {}} as CallContext;
    const scope: any = guardScope(context, identityOf({name: "ada"}));
    expect(scope.path).toBe("/vault.VaultService/Stats");
    expect(scope.method).toBe("POST");
    expect(scope.headers["x-tenant"]).toBe("acme");
  });
});

describe("guard over a socket", () => {

  it("should refuse an anonymous caller with UNAUTHENTICATED", async () => {
    await withServer(IdentifiedApplication, async port => {
      await expect(unary(clientOf(port), "SayHello", {name: "ada"})).rejects.toMatchObject({
        code: status.UNAUTHENTICATED
      });
    });
  });

  it("should refuse an unknown token with UNAUTHENTICATED", async () => {
    await withServer(IdentifiedApplication, async port => {
      await expect(unary(clientOf(port), "SayHello", {name: "ada"}, bearer("nope"))).rejects.toMatchObject({
        code: status.UNAUTHENTICATED
      });
    });
  });

  it("should allow an identified caller", async () => {
    await withServer(IdentifiedApplication, async port => {
      await expect(unary(clientOf(port), "SayHello", {name: "ada"}, bearer("editor")))
        .resolves.toEqual({message: "Hello, ada"});
    });
  });

  it("should refuse an identified caller without the grant with PERMISSION_DENIED", async () => {
    /** the 401/403 split, in gRPC terms */
    await withServer(WriteApplication, async port => {
      await expect(unary(clientOf(port), "SayHello", {name: "ada"}, bearer("viewer"))).rejects.toMatchObject({
        code: status.PERMISSION_DENIED
      });
    });
  });

  it("should allow a caller holding the permission", async () => {
    await withServer(WriteApplication, async port => {
      await expect(unary(clientOf(port), "SayHello", {name: "ada"}, bearer("editor")))
        .resolves.toEqual({message: "wrote ada"});
    });
  });

  it("should apply a rule list built like @SecurityConfiguration", async () => {
    await withServer(RoleApplication, async port => {
      await expect(unary(clientOf(port), "SayHello", {}, bearer("editor")))
        .resolves.toEqual({message: "role"});
      await expect(unary(clientOf(port), "SayHello", {}, bearer("viewer"))).rejects.toMatchObject({
        code: status.PERMISSION_DENIED
      });
    });
  });

  it("should reject a malformed rule at load time", () => {
    /** the same failure an http rule produces, at the same moment */
    expect(() => guard("hasRole('ADMIN')")).toThrow(/unknown rule function/);
  });

  it("should expose the guardsFrom adapter", () => {
    expect(typeof guardsFrom).toBe("function");
  });
});
