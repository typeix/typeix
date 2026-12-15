import {createGuardChain, createSecurityProviders, SecurityConfiguration} from "./security-configuration";
import {getClassMetadata} from "@typeix/metadata";
import {getBootstrapContributors, Module as TypeixModule, ModuleInjector} from "@typeix/modules";
import {createModuleInjector, RootModule} from "@typeix/resty";
import {DefaultAuthenticator, TokenChecker} from "../identity/checkers";
import {Authenticator} from "../identity/store";
import {identityOf, guestIdentity} from "../identity/model";
import {GuardChain} from "../guard/chain";

describe("createGuardChain", () => {

  it("should forward every option", () => {
    const authenticator = new DefaultAuthenticator()
      .add(new TokenChecker(() => identityOf({name: "x"})));
    const guestFactory = () => guestIdentity({tenant: "acme"});
    const chain = createGuardChain({
      guards: builder => builder.anyRequest("identified()"),
      tokenHeader: "x-key",
      tokenPrefix: "Key",
      challengeMessage: "challenge",
      denialMessage: "denied",
      guestFactory
    }, authenticator);
    expect(chain).toBeInstanceOf(GuardChain);
    const options = (chain as any).options;
    expect(options.tokenHeader).toBe("x-key");
    expect(options.tokenPrefix).toBe("Key");
    expect(options.challengeMessage).toBe("challenge");
    expect(options.denialMessage).toBe("denied");
    expect(options.guestFactory).toBe(guestFactory);
    expect(options.authenticator).toBe(authenticator);
  });

  it("should build the rule list", () => {
    const chain = createGuardChain({guards: builder => builder.match("/a", "allow()")});
    expect((chain as any).options.guards.getRules().length).toBe(1);
  });
});

describe("authenticator sources", () => {

  function stubInjector() {
    const instances = new Map<any, any>();
    return {
      instances,
      injector: {
        createAndResolve: (provider: any) => {
          if (!instances.has(provider.provide)) {
            instances.set(provider.provide, typeof provider.useFactory === "function" ?
              provider.useFactory() :
              provider.useValue ?? new provider.useClass());
          }
          return instances.get(provider.provide);
        },
        get: (token: any) => instances.get(token),
        has: (token: any) => instances.has(token),
        set: (token: any, value: any) => instances.set(token, value)
      }
    };
  }

  it("should accept a provider factory as the idiomatic form", () => {
    const built = createSecurityProviders({
      guards: g => g.anyRequest("allow()"),
      authenticator: {provide: DefaultAuthenticator, useFactory: () => new DefaultAuthenticator()}
    });
    const {injector, instances} = stubInjector();
    expect((built as any)(injector)).toBeInstanceOf(GuardChain);
    expect(instances.get(DefaultAuthenticator)).toBeInstanceOf(DefaultAuthenticator);
  });

  it("should accept a ready-made authenticator as a value provider", () => {
    const authenticator = new DefaultAuthenticator([new TokenChecker(() => null)]);
    const built = createSecurityProviders({
      guards: g => g.anyRequest("allow()"),
      authenticator: {provide: DefaultAuthenticator, useValue: authenticator}
    });
    const {injector, instances} = stubInjector();
    expect((built as any)(injector)).toBeInstanceOf(GuardChain);
    expect(instances.get(DefaultAuthenticator)).toBe(authenticator);
  });

  it("should reject a bare instance with an actionable message", () => {
    expect(() => createSecurityProviders({
      guards: g => g.anyRequest("allow()"),
      authenticator: new DefaultAuthenticator() as any
    })).toThrow(/use \{provide: DefaultAuthenticator, useFactory: \(\) => instance\}/);
  });

  it("should build the chain without an authenticator, every caller is a guest", () => {
    const built = createSecurityProviders({guards: g => g.anyRequest("allow()")});
    expect(built).toBeInstanceOf(GuardChain);
  });

  it("should keep createGuardChain for a caller-owned instance", () => {
    const authenticator = new DefaultAuthenticator();
    const chain = createGuardChain({guards: g => g.anyRequest("allow()")}, authenticator);
    expect((chain as any).options.authenticator).toBe(authenticator);
  });

  it("should resolve a factory with the declared dependencies", () => {
    class Service {
      value = 42;
    }
    const built = createSecurityProviders({
      guards: g => g.anyRequest("allow()"),
      providers: [Service],
      authenticator: (service: Service) => {
        expect(service).toBeInstanceOf(Service);
        return new DefaultAuthenticator();
      }
    });
    expect(typeof built).toBe("function");
    /** a minimal injector stub, the real one is covered by the end to end spec */
    const instances = new Map<any, any>();
    const injector = {
      createAndResolve: (provider: any) => {
        if (!instances.has(provider.provide)) {
          instances.set(provider.provide, new provider.useClass());
        }
        return instances.get(provider.provide);
      },
      get: (token: any) => instances.get(token),
      has: (token: any) => instances.has(token),
      set: (token: any, value: any) => instances.set(token, value)
    };
    expect((built as any)(injector)).toBeInstanceOf(GuardChain);
    /** the authenticator is registered under its token so application code can reach it */
    expect(instances.get(DefaultAuthenticator)).toBeInstanceOf(DefaultAuthenticator);
  });

  it("should accept a provider with useFactory", () => {
    const {injector, instances} = stubInjector();
    const built = createSecurityProviders({
      guards: g => g.anyRequest("allow()"),
      authenticator: {provide: "Custom", useFactory: () => new DefaultAuthenticator()}
    });
    /** the factory is invoked by the builder, not by `createAndResolve` */
    expect((built as any)(injector)).toBeInstanceOf(GuardChain);
    expect(instances.get("Custom")).toBeInstanceOf(DefaultAuthenticator);
    /** nothing to resolve, so no dependency lookups were needed */
    expect(instances.size).toBe(1);
  });

  it("should accept a provider with useValue", () => {
    const {injector, instances} = stubInjector();
    const value = new DefaultAuthenticator();
    const built = createSecurityProviders({
      guards: g => g.anyRequest("allow()"),
      authenticator: {provide: "V", useValue: value}
    });
    expect((built as any)(injector)).toBeInstanceOf(GuardChain);
    expect(instances.get("V")).toBe(value);
  });

  it("should accept a provider with useClass", () => {
    class StaticAuthenticator implements Authenticator {
      async authenticate(): Promise<null> {
        return null;
      }
    }
    const {injector, instances} = stubInjector();
    const built = createSecurityProviders({
      guards: g => g.anyRequest("allow()"),
      authenticator: {provide: "C", useClass: StaticAuthenticator}
    });
    expect((built as any)(injector)).toBeInstanceOf(GuardChain);
    /** constructed by the injector, not handed over as the class itself */
    expect(instances.get("C")).toBeInstanceOf(StaticAuthenticator);
  });

  it("should take the factory arguments from the shared providers", () => {
    const {injector, instances} = stubInjector();
    class SharedStore {
    }
    const authenticator = new DefaultAuthenticator();
    instances.set(SharedStore, new SharedStore());
    instances.set(DefaultAuthenticator, authenticator);
    const built = createSecurityProviders(
      {
        guards: g => g.anyRequest("allow()"),
        authenticator: (store: SharedStore, auth: DefaultAuthenticator) => auth
      },
      [SharedStore, DefaultAuthenticator]
    );
    expect((built as any)(injector)).toBeInstanceOf(GuardChain);
    /** the injector already owned the instance, so nothing was overwritten */
    expect(instances.get(DefaultAuthenticator)).toBe(authenticator);
  });

  it("should fail at boot when the factory wants more than the module shares", () => {
    const {injector} = stubInjector();
    const built = createSecurityProviders(
      {
        guards: g => g.anyRequest("allow()"),
        authenticator: (store: any) => new DefaultAuthenticator()
      },
      []
    );
    expect(() => (built as any)(injector)).toThrow(/declares 1 dependencies/);
  });
});

describe("SecurityConfiguration", () => {

  it("should reject a config without guards", () => {
    expect(() => SecurityConfiguration(undefined as any)).toThrow(/guards is required/);
    expect(() => SecurityConfiguration({} as any)).toThrow(/guards is required/);
  });

  it("should publish the chain as an after-graph contribution", () => {
    class Target {
    }
    SecurityConfiguration({guards: builder => builder.anyRequest("allow()")})(Target);
    const contributors = getBootstrapContributors(Target, "after-graph");
    expect(contributors.length).toBe(1);
    const contribution: any = contributors[0]({phase: "after-graph", shared: undefined, isSync: false});
    expect(contribution.interceptors.length).toBe(1);
    expect(contribution.interceptors[0].provide).toBe(GuardChain);
    expect(contribution.interceptors[0].useValue).toBeInstanceOf(GuardChain);
  });

  it("should install the chain into the server configuration", async () => {
    @SecurityConfiguration({guards: builder => builder.anyRequest("allow()")})
    @RootModule({shared_providers: [], controllers: []})
    class App {
    }
    const {config} = await createModuleInjector(App);
    const interceptors = config.interceptors ?? [];
    expect(interceptors.length).toBe(1);
    expect((interceptors[0] as any).provide).toBe(GuardChain);
  });

  it("should fail at declaration time on an invalid rule", () => {
    expect(() => SecurityConfiguration({
      guards: builder => builder.match("/x", "hasRole('ADMIN')")
    })).toThrow(/unknown rule function/);
  });

  it("should make a shared DefaultAuthenticator constructible", () => {
    /** `@Injectable()` adds `design:paramtypes: [Array]`, which `useClass` cannot resolve */
    @RootModule({shared_providers: [DefaultAuthenticator], controllers: []})
    class App {
    }
    SecurityConfiguration({
      guards: builder => builder.anyRequest("allow()"),
      authenticator: (authenticator: DefaultAuthenticator) => authenticator
    })(App);
    const {shared_providers} = getClassMetadata(TypeixModule, App).args;
    expect(typeof shared_providers[0].useFactory).toBe("function");
    const moduleInjector = ModuleInjector.Sync.createAndResolve(App, shared_providers);
    expect(moduleInjector.getInjector(App).get(DefaultAuthenticator)).toBeInstanceOf(DefaultAuthenticator);
  });
});
