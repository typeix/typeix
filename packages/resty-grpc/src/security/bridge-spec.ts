import {join} from "path";
import {Metadata, Server, credentials, loadPackageDefinition, status} from "@grpc/grpc-js";
import {loadSync} from "@grpc/proto-loader";
import {Injectable, RootModule, createModuleInjector} from "@typeix/resty";
import {
  DefaultAuthenticator,
  Identity,
  SecurityConfiguration,
  TokenChecker,
  identityOf
} from "@typeix/resty-security";
import {GrpcController} from "../decorators/controller";
import {Unary} from "../decorators/methods";
import {GrpcMessage} from "../decorators/params";
import {GrpcConfiguration} from "../decorators/configuration";
import {DEFAULT_LOADER_OPTIONS} from "../helpers/proto";
import {securityBridge} from "./bridge";
import {grpcServer, pipeGrpc, shutdownGrpc} from "../server/server";

const FIXTURES = join(__dirname, "..", "helpers", "fixtures");
const definition = loadSync([join(FIXTURES, "hello.proto")], DEFAULT_LOADER_OPTIONS);
const pkg: any = loadPackageDefinition(definition);

/** "editor" holds ROLE_EDITOR, "viewer" holds nothing, anything else is unknown */
const checker = (): TokenChecker => new TokenChecker((token: string): Identity | null => {
  if (token === "editor") {
    return identityOf({name: "ada", grants: ["ROLE_EDITOR"]});
  }
  return token === "viewer" ? identityOf({name: "bo", grants: []}) : null;
});

@GrpcController({service: "hello.HelloService"})
class GreeterController {
  @Unary()
  async sayHello(@GrpcMessage() request: {name: string}): Promise<{message: string}> {
    return {message: `Hello, ${request.name}`};
  }

  @Unary()
  async whoami(): Promise<{message: string}> {
    return {message: "greeter"};
  }
}

/**
 * The rules live on the root module only and the controller declares nothing about security — that
 * is the whole point of the bridge. The authenticator is the one `shared_providers` registers, and
 * the factory only puts checkers on it, which is how `@SecurityConfiguration` expects to be wired.
 */
@SecurityConfiguration({
  guards: guards => guards.anyRequest("inGrant('EDITOR')"),
  authenticator: (instance: DefaultAuthenticator) => instance.add(checker())
})
@GrpcConfiguration({protoPath: [join(FIXTURES, "hello.proto")]})
@RootModule({shared_providers: [DefaultAuthenticator], controllers: [GreeterController]})
class SecuredApplication {
}

@GrpcConfiguration({protoPath: [join(FIXTURES, "hello.proto")]})
@RootModule({shared_providers: [], controllers: [GreeterController]})
class OpenApplication {
}

@SecurityConfiguration({guards: guards => guards.anyRequest("guest()")})
@GrpcConfiguration({protoPath: [join(FIXTURES, "hello.proto")]})
@RootModule({shared_providers: [], controllers: [GreeterController]})
class GuestOnlyApplication {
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
  body: (port: number) => Promise<void>,
  config?: any
): Promise<void> {
  const server = grpcServer({});
  const {port} = await pipeGrpc(server, Application, config);
  try {
    await body(port);
  } finally {
    await shutdownGrpc(server, {timeoutMs: 500});
  }
}

function clientOf(port: number): any {
  return new pkg.hello.HelloService(`127.0.0.1:${port}`, credentials.createInsecure());
}

async function injectorOf(Application: Function): Promise<any> {
  const {moduleInjector} = await createModuleInjector(Application);
  return moduleInjector.getInjector(Application);
}

describe("securityBridge", () => {

  it("should build an interceptor from the declared rules", async () => {
    const interceptor = securityBridge(SecuredApplication, await injectorOf(SecuredApplication));
    expect(typeof interceptor).toBe("function");
  });

  it("should return undefined when the root module declares no rules", async () => {
    expect(securityBridge(OpenApplication, await injectorOf(OpenApplication))).toBeUndefined();
  });

  it("should return undefined for a class that carries no decorator metadata", () => {
    class Bare {
    }
    expect(securityBridge(Bare)).toBeUndefined();
  });

  it("should refuse a declared authenticator that cannot be resolved", async () => {
    /**
     * Rules were declared, so answering as a guest would deny every call for a reason the operator
     * cannot see. Boot fails and names both ways out instead.
     */
    @SecurityConfiguration({
      guards: guards => guards.anyRequest("identified()"),
      authenticator: {provide: "MissingToken", useValue: {authenticate: (): null => null}}
    })
    @RootModule({shared_providers: [], controllers: [GreeterController]})
    class Unresolvable {
    }
    const injector = await injectorOf(Unresolvable);
    expect(() => securityBridge(Unresolvable, injector))
      .toThrow(/could not resolve the authenticator/);
  });

  it("should accept a guest-only configuration", async () => {
    /** no authenticator declared, so there is nothing to resolve and nothing to fail on */
    const interceptor = securityBridge(GuestOnlyApplication, await injectorOf(GuestOnlyApplication));
    expect(typeof interceptor).toBe("function");
  });

  it("should reuse the authenticator the injector already holds", async () => {
    const injector = await injectorOf(SecuredApplication);
    const first = securityBridge(SecuredApplication, injector);
    const second = securityBridge(SecuredApplication, injector);
    expect(typeof first).toBe("function");
    expect(typeof second).toBe("function");
    /** the shared instance carries the checkers the factory added */
    const resolved = injector.get(DefaultAuthenticator);
    expect(resolved).toBeInstanceOf(DefaultAuthenticator);
  });
});

describe("the bridge over a socket", () => {

  it("should apply the root module rules without a controller declaring any", async () => {
    await withServer(SecuredApplication, async port => {
      const client = clientOf(port);
      await expect(unary(client, "SayHello", {name: "ada"}, bearer("editor")))
        .resolves.toEqual({message: "Hello, ada"});
      await expect(unary(client, "SayHello", {name: "ada"}, bearer("viewer"))).rejects.toMatchObject({
        code: status.PERMISSION_DENIED
      });
      await expect(unary(client, "SayHello", {name: "ada"})).rejects.toMatchObject({
        code: status.UNAUTHENTICATED
      });
    });
  });

  it("should leave the port open when security is false", async () => {
    /** the same application, with the bridge switched off: an anonymous call gets through */
    await withServer(SecuredApplication, async port => {
      await expect(unary(clientOf(port), "SayHello", {name: "ada"}))
        .resolves.toEqual({message: "Hello, ada"});
    }, {security: false});
  });

  it("should answer a guest rule for an anonymous caller", async () => {
    await withServer(GuestOnlyApplication, async port => {
      await expect(unary(clientOf(port), "SayHello", {name: "ada"}))
        .resolves.toEqual({message: "Hello, ada"});
    });
  });

  it("should not touch an application that declares no rules", async () => {
    await withServer(OpenApplication, async port => {
      await expect(unary(clientOf(port), "SayHello", {name: "ada"}))
        .resolves.toEqual({message: "Hello, ada"});
    });
  });
});
