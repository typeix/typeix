import {createServer, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Controller, GET, Inject, Injectable, pipeServer, RootModule} from "@typeix/resty";
import {getClassMetadata} from "@typeix/metadata";
import {Module as TypeixModule} from "@typeix/modules";
import {DefaultAuthenticator, LoginChecker, TokenChecker} from "../identity/checkers";
import {Identity, identityOf} from "../identity/model";
import {IdentityStore} from "../identity/store";
import {PasswordHasher} from "../identity/password-hasher";
import {createSecurityProviders, SecurityConfiguration} from "./security-configuration";
import {GuardChain} from "../guard/chain";

@Injectable()
class UsersStore implements IdentityStore {
  async find(name: string): Promise<Identity | null> {
    return name === "ada" ? identityOf({name, grants: ["ROLE_EDITOR"]}) : null;
  }

  async passwordOf(name: string): Promise<string | null> {
    return name === "ada" ? "plain:secret" : null;
  }
}

const PASSWORD_HASHER: PasswordHasher = {
  hash: async (value: string) => `plain:${value}`,
  verify: async (value: string, stored: string) => stored === `plain:${value}`
};

@Controller({path: "/whoami"})
class WhoamiController {
  constructor(@Inject(DefaultAuthenticator) private readonly authenticator: DefaultAuthenticator) {
  }

  @GET()
  read(): object {
    return {checkers: (this.authenticator as any).checkers.length};
  }
}

/**
 * The provider form, but the root module already registered an authenticator under the same token:
 * the shared one wins, the declared factory is not even invoked.
 */
@SecurityConfiguration({
  authenticator: {provide: DefaultAuthenticator, useFactory: () => new DefaultAuthenticator()},
  guards: guards => guards.anyRequest("identified()")
})
@RootModule({
  shared_providers: [{
    provide: DefaultAuthenticator,
    useFactory: () => new DefaultAuthenticator([
      new TokenChecker(token => token === "shared" ? identityOf({name: "svc"}) : null)
    ])
  }],
  controllers: [WhoamiController]
})
class ReuseApplication {
}

/**
 * A provider whose own `useFactory` needs a dependency: the provider declares it in `providers`, and
 * the same users store is shared so the controller can be injected with it too.
 */
@SecurityConfiguration({
  authenticator: {
    provide: DefaultAuthenticator,
    useFactory: (store: UsersStore) => new DefaultAuthenticator([new LoginChecker(store, PASSWORD_HASHER)]),
    providers: [UsersStore]
  },
  guards: guards => guards.anyRequest("identified()")
})
@RootModule({shared_providers: [UsersStore], controllers: [WhoamiController]})
class ProviderFactoryApplication {
}

/**
 * A zero-parameter factory while the root module shares unrelated providers: the shared list must not
 * be mistaken for the factory's parameter list.
 */
@SecurityConfiguration({
  authenticator: () => new DefaultAuthenticator([
    new TokenChecker(token => token === "static" ? identityOf({name: "svc"}) : null)
  ]),
  guards: guards => guards.anyRequest("identified()")
})
@RootModule({shared_providers: [UsersStore], controllers: [WhoamiController]})
class NoArgumentsApplication {
}

function send(port: number, path: string, headers: Record<string, string> = {}): Promise<{status: number; body: any}> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({port, path, headers}, (response: IncomingMessage) => {
      const chunks: Array<Buffer> = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let body: any = text;
        try {
          body = JSON.parse(text);
        } catch {
          body = text;
        }
        resolve({status: response.statusCode!, body});
      });
    });
    request.on("error", reject);
    request.end();
  });
}

function listen(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise(resolve => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
}

function close(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()));
}

async function withServer(Application: Function, body: (port: number) => Promise<void>): Promise<void> {
  const server = createServer();
  await pipeServer(server, Application);
  const port = await listen(server);
  try {
    await body(port);
  } finally {
    await close(server);
  }
}

describe("every authenticator declaration form", () => {

  describe("provider form, token already registered by the root module", () => {

    it("should reuse the registered authenticator instead of building a second one", async () => {
      await withServer(ReuseApplication, async port => {
        /** the shared checker answers, so the empty declared factory was correctly ignored */
        expect((await send(port, "/whoami", {authorization: "Bearer shared"})).status).toBe(200);
        /** nothing matched the empty authenticator, so this proves the declared one is not in use */
        expect((await send(port, "/whoami", {authorization: "Bearer other"})).status).toBe(401);
      });
    });

    it("should expose the shared instance through @Inject", async () => {
      await withServer(ReuseApplication, async port => {
        const response = await send(port, "/whoami", {authorization: "Bearer shared"});
        expect(response.body).toEqual({checkers: 1});
      });
    });
  });

  describe("provider form with its own providers", () => {

    it("should resolve the provider's dependencies from the injector", async () => {
      await withServer(ProviderFactoryApplication, async port => {
        const encoded = Buffer.from("ada:secret").toString("base64");
        expect((await send(port, "/whoami", {authorization: `Basic ${encoded}`})).status).toBe(200);
      });
    });

    it("should reject a wrong password", async () => {
      await withServer(ProviderFactoryApplication, async port => {
        const encoded = Buffer.from("ada:wrong").toString("base64");
        expect((await send(port, "/whoami", {authorization: `Basic ${encoded}`})).status).toBe(401);
      });
    });
  });

  describe("zero-parameter factory", () => {

    it("should not mistake the shared providers for its arguments", async () => {
      await withServer(NoArgumentsApplication, async port => {
        expect((await send(port, "/whoami", {authorization: "Bearer static"})).status).toBe(200);
      });
    });
  });
});

describe("shared provider normalization", () => {

  it("should leave a provider the application wrote under the authenticator token", () => {
    const custom = () => new DefaultAuthenticator([new TokenChecker(() => null)]);

    @RootModule({shared_providers: [{provide: DefaultAuthenticator, useFactory: custom}, UsersStore], controllers: []})
    class Application {
    }

    SecurityConfiguration({
      guards: guards => guards.anyRequest("allow()"),
      authenticator: {provide: DefaultAuthenticator, useFactory: () => new DefaultAuthenticator()}
    })(Application);

    const {shared_providers} = getClassMetadata(TypeixModule, Application).args;
    /** the application's factory is kept: rewriting it would silently drop its checkers */
    expect(shared_providers[0].useFactory).toBe(custom);
  });

  it("should normalize the redundant {provide, useClass} spelling", () => {
    @RootModule({shared_providers: [{provide: DefaultAuthenticator, useClass: DefaultAuthenticator}], controllers: []})
    class Application {
    }

    SecurityConfiguration({
      guards: guards => guards.anyRequest("allow()"),
      authenticator: {provide: DefaultAuthenticator, useFactory: () => new DefaultAuthenticator()}
    })(Application);

    const entry: any = getClassMetadata(TypeixModule, Application).args.shared_providers[0];
    expect(typeof entry.useFactory).toBe("function");
    expect(entry.useClass).toBeUndefined();
  });

  it("should accept a class that is not a root module", () => {
    class Plain {
    }
    expect(() => SecurityConfiguration({guards: guards => guards.anyRequest("allow()")})(Plain)).not.toThrow();
  });

  it("should not register a declared provider that already resolves", () => {
    const registered = new UsersStore();
    const created: Array<any> = [];
    const injector = {
      has: () => false,
      get: (token: any) => {
        if (token === UsersStore) {
          return registered;
        }
        throw new Error(`No provider ${String(token)}`);
      },
      createAndResolve: (provider: any) => {
        created.push(provider);
        return provider;
      },
      set: () => undefined
    };
    const built = createSecurityProviders({
      guards: builder => builder.anyRequest("allow()"),
      providers: [UsersStore],
      authenticator: (store: UsersStore) => {
        expect(store).toBe(registered);
        return new DefaultAuthenticator();
      }
    }) as (injector: any) => GuardChain;

    expect(built(injector)).toBeInstanceOf(GuardChain);
    /** the shared registration is reused, `createAndResolve` would throw on a duplicate token */
    expect(created).toHaveLength(0);
  });
});
