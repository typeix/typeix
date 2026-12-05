import {createGuardChain, SecurityConfiguration} from "./security-configuration";
import {getMetadata} from "@typeix/metadata";
import {APPLICATION_INTERCEPTORS, getServerInterceptors} from "@typeix/resty";
import {DefaultAuthenticator, TokenChecker} from "../identity/checkers";
import {identityOf, guestIdentity} from "../identity/model";
import {GuardChain} from "../guard/chain";

describe("createGuardChain", () => {

  it("should forward every option", () => {
    const authenticator = new DefaultAuthenticator()
      .add(new TokenChecker(() => identityOf({name: "x"})));
    const guestFactory = () => guestIdentity({tenant: "acme"});
    const chain = createGuardChain({
      guards: builder => builder.anyRequest("identified()"),
      authenticator,
      tokenHeader: "x-key",
      tokenPrefix: "Key",
      challengeMessage: "challenge",
      denialMessage: "denied",
      guestFactory
    });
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
    const chain = createGuardChain({guards: builder => builder.match("/a", "open()")});
    expect((chain as any).options.guards.getRules().length).toBe(1);
  });
});

describe("SecurityConfiguration", () => {

  it("should reject a config without guards", () => {
    expect(() => SecurityConfiguration(undefined as any)).toThrow(/guards is required/);
    expect(() => SecurityConfiguration({} as any)).toThrow(/guards is required/);
  });

  it("should publish a value provider for the chain", () => {
    class Target {
    }
    SecurityConfiguration({guards: builder => builder.anyRequest("open()")})(Target);
    const published = getMetadata(APPLICATION_INTERCEPTORS, Target);
    expect(published.interceptors.length).toBe(1);
    expect(published.interceptors[0].provide).toBe(GuardChain);
    expect(published.interceptors[0].useValue).toBeInstanceOf(GuardChain);
  });

  it("should be readable through the resty helper", () => {
    class Target {
    }
    SecurityConfiguration({guards: builder => builder.anyRequest("open()")})(Target);
    expect(getServerInterceptors(Target).length).toBe(1);
  });

  it("should fail at declaration time on an invalid rule", () => {
    expect(() => SecurityConfiguration({
      guards: builder => builder.match("/x", "hasRole('ADMIN')")
    })).toThrow(/unknown rule function/);
  });
});
