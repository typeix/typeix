import {createServer, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Controller, GET, Inject, Injectable, Module, pipeServer, RootModule} from "@typeix/resty";
import {DefaultAuthenticator, LoginChecker, TokenChecker} from "../identity/checkers";
import {Identity, identityOf} from "../identity/model";
import {IdentityStore} from "../identity/store";
import {PasswordHasher} from "../identity/password-hasher";
import {SecurityConfiguration} from "./security-configuration";

/**
 * A store that has to be injected: the point of the factory form is that the authenticator is built
 * by the injector, with its own dependencies, instead of at class-definition time.
 */
@Injectable()
class UsersStore implements IdentityStore {
  calls = 0;

  async find(name: string): Promise<Identity | null> {
    this.calls++;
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

@Controller({path: "/articles"})
class ArticlesController {
  constructor(@Inject(DefaultAuthenticator) private readonly authenticator: DefaultAuthenticator) {
  }

  @GET()
  async list(): Promise<object> {
    /** the chain and the controller share one authenticator instance */
    return {
      articles: [],
      checkers: (this.authenticator as any).checkers.length
    };
  }
}

/**
 * A feature module, to prove the authenticator stays **shared**: both tokens live on the shared
 * injector, so a controller in an imported module resolves the very same instance as the chain.
 */
@Controller({path: "/feature"})
class FeatureController {
  constructor(
    @Inject(DefaultAuthenticator) private readonly authenticator: DefaultAuthenticator,
    @Inject(UsersStore) private readonly store: UsersStore
  ) {
  }

  @GET()
  async read(): Promise<object> {
    /** the same store instance the authenticator was built with, no second copy */
    await this.store.find("ada");
    return {checkers: (this.authenticator as any).checkers.length, calls: this.store.calls};
  }
}

@Module({providers: [], controllers: [FeatureController]})
class FeatureModule {
}

/**
 * Neither `providers` nor a factory provider: both services are declared in `shared_providers`, the
 * injector builds them, and the factory receives them in declaration order.
 */
@SecurityConfiguration({
  authenticator: (store: UsersStore, authenticator: DefaultAuthenticator) => authenticator
    .add(new LoginChecker(store, PASSWORD_HASHER)),
  guards: guards => guards
    .match("/health", "allow()")
    .anyRequest("identified()")
})
@RootModule({
  shared_providers: [UsersStore, DefaultAuthenticator],
  controllers: [ArticlesController],
  imports: [FeatureModule]
})
class Application {
}

/**
 * The same thing with an explicit provider object and a token checker, to cover the provider form.
 */
const TOKEN = "TokenAuthenticator";

@Controller({path: "/ping"})
class PingController {
  @GET()
  ping(): object {
    return {pong: true};
  }
}

@SecurityConfiguration({
  authenticator: {
    provide: TOKEN,
    useFactory: () => new DefaultAuthenticator([
      new TokenChecker(token => token === "static" ? identityOf({name: "svc", grants: ["ROLE_SVC"]}) : null)
    ])
  },
  guards: guards => guards.anyRequest("identified()")
})
@RootModule({shared_providers: [], controllers: [PingController]})
class ProviderApplication {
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

describe("authenticator through DI", () => {

  describe("shared providers", () => {

    let server: ReturnType<typeof createServer>;
    let port: number;

    beforeAll(async () => {
      server = createServer();
      await pipeServer(server, Application);
      port = await listen(server);
    });

    afterAll(async () => {
      await close(server);
    });

    it("should build the authenticator with injected dependencies", async () => {
      /** the store was constructed by the injector and handed to the factory */
      const encoded = Buffer.from("ada:secret").toString("base64");
      const allowed = await send(port, "/articles", {authorization: `Basic ${encoded}`});
      expect(allowed.status).toBe(200);
      expect(allowed.body).toEqual({articles: [], checkers: 1});
    });

    it("should reject a wrong password", async () => {
      const encoded = Buffer.from("ada:wrong").toString("base64");
      expect((await send(port, "/articles", {authorization: `Basic ${encoded}`})).status).toBe(401);
    });

    it("should leave an open route reachable", async () => {
      expect((await send(port, "/health")).status).toBe(404);
    });

    it("should deny without credentials", async () => {
      expect((await send(port, "/articles")).status).toBe(401);
    });

    it("should hand the chain's instance to @Inject", async () => {
      /** `@Inject(DefaultAuthenticator)` resolves to the same object the factory configured */
      const injector: any = (Application as any)["@typeix:moduleInjector"].getInjector(Application);
      const authenticator = injector.get(DefaultAuthenticator);
      expect(authenticator).toBeInstanceOf(DefaultAuthenticator);
      expect((authenticator as any).checkers.length).toBe(1);
    });

    it("should keep the shared provider list resolvable", async () => {
      const injector: any = (Application as any)["@typeix:moduleInjector"].getInjector(Application);
      expect(injector.get(UsersStore)).toBeInstanceOf(UsersStore);
    });

    it("should share one authenticator and one store with an imported module", async () => {
      /** a feature module's controller resolves through the shared injector */
      const sharedInjector: any = (Application as any)["@typeix:moduleInjector"].getInjector(Application);
      const store: UsersStore = sharedInjector.get(UsersStore);
      const before = store.calls;
      const encoded = Buffer.from("ada:secret").toString("base64");
      const allowed = await send(port, "/feature", {authorization: `Basic ${encoded}`});
      expect(allowed.status).toBe(200);
      /**
       * One checker from the root factory, and the counter reflects the shared store: the chain's
       * `find` plus the handler's. A duplicate would report `calls: 1` from its own instance and
       * leave `store.calls` untouched.
       */
      expect(allowed.body).toEqual({checkers: 1, calls: before + 2});
      expect(store.calls).toBe(before + 2);
    });
  });

  describe("provider form", () => {

    let server: ReturnType<typeof createServer>;
    let port: number;

    beforeAll(async () => {
      server = createServer();
      await pipeServer(server, ProviderApplication);
      port = await listen(server);
    });

    afterAll(async () => {
      await close(server);
    });

    it("should use the provider factory", async () => {
      const allowed = await send(port, "/ping", {authorization: "Bearer static"});
      expect(allowed.status).toBe(200);
      expect(allowed.body).toEqual({pong: true});
    });

    it("should reject an unknown token", async () => {
      expect((await send(port, "/ping", {authorization: "Bearer other"})).status).toBe(401);
    });
  });
});
