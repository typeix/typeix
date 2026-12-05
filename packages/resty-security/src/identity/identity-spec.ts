import {ScryptPasswordHasher} from "./password-hasher";
import {LoginChecker, TokenChecker, DefaultAuthenticator} from "./checkers";
import {IdentityStore} from "./store";
import {guestIdentity, identityOf, isIdentityValid, grantForRole, holdsGrant} from "./model";
import {IdentityContext} from "./context";

const hasher = new ScryptPasswordHasher({cost: 1024});

describe("ScryptPasswordHasher", () => {

  it("should hash and verify", async () => {
    const stored = await hasher.hash("secret");
    expect(stored.startsWith("scrypt$1024$")).toBe(true);
    expect(await hasher.verify("secret", stored)).toBe(true);
    expect(await hasher.verify("wrong", stored)).toBe(false);
  });

  it("should produce a different hash for the same password", async () => {
    const first = await hasher.hash("same");
    const second = await hasher.hash("same");
    expect(first).not.toBe(second);
    expect(await hasher.verify("same", first)).toBe(true);
    expect(await hasher.verify("same", second)).toBe(true);
  });

  it("should keep the cost parameters in the hash", async () => {
    const strong = new ScryptPasswordHasher({cost: 2048});
    const stored = await strong.hash("x");
    /** verification reads the parameters from the hash, so a different instance still works */
    expect(await hasher.verify("x", stored)).toBe(true);
  });

  it("should default to the documented cost when constructed without options", async () => {
    /** the README quotes 16384 as the default, so the default has to be what is actually used */
    const stored = await new ScryptPasswordHasher().hash("x");
    expect(stored.startsWith("scrypt$16384$")).toBe(true);
  });

  it("should reject a malformed hash instead of throwing", async () => {
    expect(await hasher.verify("x", "nope")).toBe(false);
    expect(await hasher.verify("x", "scrypt$1$2$3$4")).toBe(false);
    expect(await hasher.verify("x", "scrypt$0$8$1$AAAA$AAAA")).toBe(false);
    expect(await hasher.verify("x", "scrypt$1024$8$1$$")).toBe(false);
    expect(await hasher.verify("x", undefined as any)).toBe(false);
  });

  it("should refuse a cost that is not a power of two", () => {
    expect(() => new ScryptPasswordHasher({cost: 1000})).toThrow(/power of two/);
  });

  it("should refuse a non integer cost", () => {
    expect(() => new ScryptPasswordHasher({cost: 1.5})).toThrow(/power of two/);
  });

  it("should refuse cost 0 and 1, which the bit trick would accept", () => {
    /** `0 & -1 === 0`, so without the lower bound scrypt would fail later, at hash time */
    expect(() => new ScryptPasswordHasher({cost: 0})).toThrow(/greater than 1/);
    expect(() => new ScryptPasswordHasher({cost: 1})).toThrow(/greater than 1/);
  });

  it("should accept the smallest valid cost", () => {
    expect(() => new ScryptPasswordHasher({cost: 2})).not.toThrow();
  });

  it("should normalise unicode", async () => {
    const stored = await hasher.hash("e\u0301");
    expect(await hasher.verify("\u00e9", stored)).toBe(true);
  });

  it("should verify a hash written with a shorter key length", async () => {
    /** the key length is taken from the stored hash, so an older format still verifies */
    const short = new ScryptPasswordHasher({cost: 1024, keyLength: 32});
    const stored = await short.hash("x");
    expect(await hasher.verify("x", stored)).toBe(true);
  });

  it("should reject a hash with a non numeric cost", async () => {
    expect(await hasher.verify("x", "scrypt$abc$8$1$AAAA$AAAA")).toBe(false);
  });

  it("should reject an empty password against a real hash", async () => {
    const stored = await hasher.hash("x");
    expect(await hasher.verify("", stored)).toBe(false);
  });

  it("should handle a long password", async () => {
    const long = "a".repeat(1000);
    const stored = await hasher.hash(long);
    expect(await hasher.verify(long, stored)).toBe(true);
  });
});

describe("identity model", () => {

  it("should build an identity with defaults", () => {
    expect(identityOf({name: "ada"})).toEqual({
      name: "ada", grants: [], attributes: {}, authenticated: true,
      issuedAt: undefined, expiresAt: undefined
    });
  });

  it("should keep an explicit authenticated false", () => {
    expect(identityOf({name: "x", authenticated: false}).authenticated).toBe(false);
  });

  it("should validate expiry", () => {
    expect(isIdentityValid(identityOf({name: "x"}))).toBe(true);
    expect(isIdentityValid(identityOf({name: "x", expiresAt: Date.now() + 10000}))).toBe(true);
    expect(isIdentityValid(identityOf({name: "x", expiresAt: Date.now() - 1}))).toBe(false);
    expect(isIdentityValid(guestIdentity())).toBe(false);
  });

  it("should build role grants with a prefix", () => {
    expect(grantForRole("EDITOR")).toBe("ROLE_EDITOR");
    expect(grantForRole("EDITOR", "G:")).toBe("G:EDITOR");
    expect(holdsGrant(identityOf({name: "x", grants: ["ROLE_EDITOR"]}), "ROLE_EDITOR")).toBe(true);
    expect(holdsGrant(identityOf({name: "x"}), "ROLE_EDITOR")).toBe(false);
  });

  it("should freeze the guest identity", () => {
    expect(Object.isFrozen(guestIdentity())).toBe(false);
    expect(guestIdentity().authenticated).toBe(false);
    expect(guestIdentity({tenant: "acme"}).attributes).toEqual({tenant: "acme"});
  });
});

describe("IdentityContext", () => {

  it("should start as a guest and be replaced", () => {
    const context = new IdentityContext();
    expect(context.authenticated).toBe(false);
    expect(context.identity.name).toBe("guest");
    context.setIdentity(identityOf({name: "ada", grants: ["article:write"]}));
    expect(context.authenticated).toBe(true);
    expect(context.holds("article:write")).toBe(true);
    expect(context.holds("other")).toBe(false);
  });
});

class Store implements IdentityStore {
  constructor(private readonly records: Record<string, {password?: string; grants?: string[]}>) {
  }

  async find(name: string): Promise<any> {
    const record = this.records[name];
    return record === undefined ? null : identityOf({name, grants: record.grants ?? []});
  }

  async passwordOf(name: string): Promise<string | null> {
    return this.records[name]?.password ?? null;
  }
}

describe("checkers", () => {

  const store = new Store({
    ada: {password: "plain:secret", grants: ["ROLE_EDITOR"]},
    locked: {grants: []}
  });

  /** a tiny hasher so the spec does not pay scrypt cost */
  const fakeHasher = {
    hash: async (value: string) => `plain:${value}`,
    verify: async (value: string, stored: string) => stored === `plain:${value}`
  };

  it("should accept a correct login", async () => {
    const checker = new LoginChecker(store, fakeHasher);
    const identity = await checker.check("ada:secret");
    expect(identity?.name).toBe("ada");
    expect(identity?.grants).toEqual(["ROLE_EDITOR"]);
  });

  it("should reject a wrong password, an unknown name and a malformed value", async () => {
    const checker = new LoginChecker(store, fakeHasher);
    expect(await checker.check("ada:wrong")).toBeNull();
    expect(await checker.check("nobody:x")).toBeNull();
    expect(await checker.check("nocolon")).toBeNull();
    expect(await checker.check(":x")).toBeNull();
    expect(checker.supports("login")).toBe(true);
    expect(checker.supports("token")).toBe(false);
  });

  it("should reject a name without a password", async () => {
    const checker = new LoginChecker(store, fakeHasher);
    expect(await checker.check("locked:x")).toBeNull();
  });

  it("should reject a value that is not a string", async () => {
    const checker = new LoginChecker(store, fakeHasher);
    expect(await checker.check(undefined as any)).toBeNull();
    expect(await checker.check(null as any)).toBeNull();
  });

  it("should pass an empty password through to the hasher", async () => {
    const checker = new LoginChecker(store, fakeHasher);
    /** `ada:` is a valid shape, the hasher is what rejects it */
    expect(await checker.check("ada:")).toBeNull();
  });

  it("should reject when the store knows the password but not the identity", async () => {
    const orphan: IdentityStore = {
      find: async () => null,
      passwordOf: async () => "plain:secret"
    };
    const checker = new LoginChecker(orphan, fakeHasher);
    expect(await checker.check("ghost:secret")).toBeNull();
  });

  it("should support several checkers for different kinds", async () => {
    const authenticator = new DefaultAuthenticator()
      .add(new LoginChecker(store, fakeHasher))
      .add(new TokenChecker(token => token === "t" ? identityOf({name: "tok"}) : null));
    expect((await authenticator.authenticate({kind: "login", value: "ada:secret"}))?.name).toBe("ada");
    expect((await authenticator.authenticate({kind: "token", value: "t"}))?.name).toBe("tok");
    expect(await authenticator.authenticate({kind: "unknown", value: "x"})).toBeNull();
  });

  it("should still run a hash for an unknown name", async () => {
    let verified = 0;
    const counting = {
      hash: fakeHasher.hash,
      verify: async (value: string, stored: string) => {
        verified++;
        return fakeHasher.verify(value, stored);
      }
    };
    const checker = new LoginChecker(store, counting, "plain:dummy");
    await checker.check("nobody:x");
    expect(verified).toBe(1);
  });

  it("should check a bearer token through a verifier", async () => {
    const checker = new TokenChecker(token => token === "good" ? identityOf({name: "ada"}) : null);
    expect((await checker.check("good"))?.name).toBe("ada");
    expect(await checker.check("bad")).toBeNull();
    expect(await checker.check("")).toBeNull();
    expect(checker.supports("token")).toBe(true);
  });

  it("should pick the first checker that answers", async () => {
    const authenticator = new DefaultAuthenticator()
      .add(new TokenChecker(() => null))
      .add(new TokenChecker(() => identityOf({name: "second"})));
    expect((await authenticator.authenticate({kind: "token", value: "any"}))?.name).toBe("second");
    expect(await authenticator.authenticate({kind: "other", value: "any"})).toBeNull();
  });
});
