import {generateKeyPairSync, createHmac} from "node:crypto";
import {base64urlDecode, base64urlDecodeString, base64urlEncode} from "./base64url";
import {signJwt} from "./signer";
import {JwtError, JwtVerifier} from "./verifier";
import {JwtTokenChecker} from "./checker";
import {DefaultAuthenticator} from "../identity/checkers";

const SECRET = "a-sufficiently-long-test-secret-value";
const OTHER_SECRET = "a-different-test-secret-value-here";
const NOW = 1_700_000_000;

const rsa = generateKeyPairSync("rsa", {modulusLength: 2048});
const RSA_PRIVATE = rsa.privateKey.export({type: "pkcs8", format: "pem"}) as string;
const RSA_PUBLIC = rsa.publicKey.export({type: "spki", format: "pem"}) as string;
const OTHER_RSA = generateKeyPairSync("rsa", {modulusLength: 2048}).publicKey.export({
  type: "spki", format: "pem"
}) as string;

function hsVerifier(overrides: any = {}): JwtVerifier {
  return new JwtVerifier({
    algorithms: ["HS256"],
    secret: SECRET,
    now: () => NOW,
    ...overrides
  });
}

/**
 * Build a token with an arbitrary header, used to forge the cases the signer refuses to produce.
 */
function forge(header: any, payload: any, signature: string): string {
  return `${base64urlEncode(JSON.stringify(header))}.${base64urlEncode(JSON.stringify(payload))}.${signature}`;
}

describe("base64url", () => {

  it("should round trip and be url safe", () => {
    const source = Buffer.from([0xff, 0xfe, 0x00, 0x3e, 0x3f]);
    const encoded = base64urlEncode(source);
    expect(encoded).not.toContain("+");
    expect(encoded).not.toContain("/");
    expect(encoded).not.toContain("=");
    expect(base64urlDecode(encoded).equals(source)).toBe(true);
  });

  it("should round trip text", () => {
    const text = "{\"sub\":\"ada\",\"n\":\"ü\"}";
    expect(base64urlDecodeString(base64urlEncode(text))).toBe(text);
  });

  it("should accept padding and the standard alphabet", () => {
    const source = Buffer.from("hello world");
    expect(base64urlDecode(source.toString("base64")).toString()).toBe("hello world");
  });

  it("should reject a non base64url character", () => {
    expect(() => base64urlDecode("a b")).toThrow(/invalid base64url/);
    expect(() => base64urlDecode("a$b")).toThrow(/invalid base64url/);
  });
});

describe("JwtVerifier", () => {

  describe("configuration", () => {

    it("should require an algorithms allowlist", () => {
      expect(() => new JwtVerifier({algorithms: []} as any)).toThrow(/allowlist is required/);
      expect(() => new JwtVerifier({} as any)).toThrow(/allowlist is required/);
    });

    it("should refuse none and unknown algorithms", () => {
      expect(() => new JwtVerifier({algorithms: ["none"]})).toThrow(/unsupported algorithm "none"/);
      expect(() => new JwtVerifier({algorithms: ["ES256"], publicKey: "x"}))
        .toThrow(/unsupported algorithm "ES256"/);
    });

    it("should require the matching key material", () => {
      expect(() => new JwtVerifier({algorithms: ["HS256"]})).toThrow(/requires a secret/);
      expect(() => new JwtVerifier({algorithms: ["RS256"]})).toThrow(/requires a publicKey/);
    });
  });

  describe("HS256", () => {

    it("should verify a valid token and map the claims", async () => {
      const token = signJwt({
        sub: "ada",
        grants: ["ROLE_EDITOR", "article:write"],
        attributes: {tenant: "acme"},
        iss: "https://issuer",
        aud: "api"
      }, {secret: SECRET, expiresIn: 60});
      const identity = await hsVerifier({issuer: "https://issuer", audience: "api"}).resolve(token);
      expect(identity).toEqual({
        name: "ada",
        grants: ["ROLE_EDITOR", "article:write"],
        attributes: {tenant: "acme"},
        authenticated: true,
        issuedAt: undefined,
        expiresAt: expect.any(Number)
      });
    });

    it("should reject a token signed with another secret", async () => {
      const token = signJwt({sub: "ada"}, {secret: OTHER_SECRET, expiresIn: 60});
      expect(await hsVerifier().resolve(token)).toBeNull();
    });

    it("should reject a tampered payload", async () => {
      const token = signJwt({sub: "ada", grants: []}, {secret: SECRET, expiresIn: 60});
      const [header, , signature] = token.split(".");
      const forged = forge(
        JSON.parse(base64urlDecodeString(header)),
        {sub: "ada", grants: ["ROLE_ADMIN"], exp: NOW + 60},
        signature
      );
      expect(await hsVerifier().resolve(forged)).toBeNull();
    });

    it("should verify HS384 and HS512 when allowed", async () => {
      for (const algorithm of ["HS384", "HS512"]) {
        const verifier = new JwtVerifier({algorithms: [algorithm], secret: SECRET, now: () => NOW});
        const token = signJwt({sub: "ada"}, {algorithm, secret: SECRET, expiresIn: 60});
        expect((await verifier.resolve(token))?.name).toBe("ada");
      }
    });

    it("should expose the reason for a failure", () => {
      const token = signJwt({sub: "ada"}, {secret: OTHER_SECRET, expiresIn: 60});
      expect(() => hsVerifier().verify(token)).toThrow(JwtError);
      try {
        hsVerifier().verify(token);
      } catch (error) {
        expect((error as JwtError).code).toBe("signature");
      }
    });
  });

  describe("RS256", () => {

    const verifier = () => new JwtVerifier({
      algorithms: ["RS256"], publicKey: RSA_PUBLIC, now: () => NOW
    });

    it("should verify a token signed with the private key", async () => {
      const token = signJwt({sub: "service", grants: ["ROLE_SERVICE"]}, {
        algorithm: "RS256", privateKey: RSA_PRIVATE, expiresIn: 60
      });
      const identity = await verifier().resolve(token);
      expect(identity?.name).toBe("service");
      expect(identity?.grants).toEqual(["ROLE_SERVICE"]);
    });

    it("should reject a token signed by another key pair", async () => {
      const other = generateKeyPairSync("rsa", {modulusLength: 2048});
      const token = signJwt({sub: "service"}, {
        algorithm: "RS256",
        privateKey: other.privateKey.export({type: "pkcs8", format: "pem"}) as string,
        expiresIn: 60
      });
      expect(await verifier().resolve(token)).toBeNull();
    });

    it("should reject a token whose algorithm is not in the allowlist", async () => {
      const token = signJwt({sub: "service"}, {
        algorithm: "RS256", privateKey: RSA_PRIVATE, expiresIn: 60
      });
      const hsOnly = new JwtVerifier({algorithms: ["HS256"], secret: SECRET, now: () => NOW});
      expect(() => hsOnly.verify(token)).toThrow(/not accepted/);
    });
  });

  /**
   * The classic attacks. Each must fail because of the allowlist, not by luck.
   */
  describe("algorithm confusion", () => {

    it("should refuse an unsigned token", () => {
      const token = forge({alg: "none", typ: "JWT"}, {sub: "ada"}, "");
      expect(() => hsVerifier().verify(token)).toThrow(/a part is empty|not accepted/);
    });

    it("should refuse alg none even with a signature present", () => {
      const token = forge({alg: "none"}, {sub: "ada"}, "c2ln");
      expect(() => hsVerifier().verify(token)).toThrow(/not accepted/);
    });

    it("should refuse an HMAC token forged with the public key as the secret", () => {
      /** the attack: an RS256 configuration must not accept HS256 signed with the public key */
      const verifier = new JwtVerifier({algorithms: ["RS256"], publicKey: RSA_PUBLIC, now: () => NOW});
      const header = base64urlEncode(JSON.stringify({alg: "HS256", typ: "JWT"}));
      const payload = base64urlEncode(JSON.stringify({sub: "attacker"}));
      const signature = base64urlEncode(
        createHmac("sha256", RSA_PUBLIC).update(`${header}.${payload}`).digest()
      );
      expect(() => verifier.verify(`${header}.${payload}.${signature}`)).toThrow(/not accepted/);
    });

    it("should refuse an RS token downgraded to HS in the header", () => {
      const verifier = hsVerifier();
      const token = signJwt({sub: "ada"}, {algorithm: "RS256", privateKey: RSA_PRIVATE, expiresIn: 60});
      expect(() => verifier.verify(token)).toThrow(/not accepted/);
    });
  });

  describe("claims", () => {

    it("should reject an expired token", async () => {
      const token = signJwt({sub: "ada", exp: NOW - 1}, {secret: SECRET});
      expect(() => hsVerifier().verify(token)).toThrow(/expired/);
    });

    it("should accept a token inside the clock tolerance", () => {
      const token = signJwt({sub: "ada", exp: NOW - 5}, {secret: SECRET});
      expect(hsVerifier({clockTolerance: 10}).resolve(token)).resolves.toBeDefined();
    });

    it("should reject a token that is not valid yet", () => {
      const token = signJwt({sub: "ada", nbf: NOW + 60}, {secret: SECRET});
      expect(() => hsVerifier().verify(token)).toThrow(/not valid yet/);
    });

    it("should accept a token whose nbf is inside the clock tolerance", async () => {
      const token = signJwt({sub: "ada", nbf: NOW + 5}, {secret: SECRET});
      expect((await hsVerifier({clockTolerance: 10}).resolve(token))?.name).toBe("ada");
    });

    it("should reject a token expiring sooner than minValidity", () => {
      const token = signJwt({sub: "ada", exp: NOW + 10}, {secret: SECRET});
      expect(() => hsVerifier({minValidity: 60}).verify(token)).toThrow(/expires in less than 60s/);
    });

    it("should reject a wrong issuer", () => {
      const token = signJwt({sub: "ada", iss: "other"}, {secret: SECRET});
      expect(() => hsVerifier({issuer: "https://issuer"}).verify(token)).toThrow(/issuer mismatch/);
    });

    it("should accept a matching issuer and audience", async () => {
      const token = signJwt({sub: "ada", iss: "me", aud: ["a", "b"]}, {secret: SECRET});
      expect((await hsVerifier({issuer: "me", audience: "b"}).resolve(token))?.name).toBe("ada");
    });

    it("should accept an audience list on either side", async () => {
      const token = signJwt({sub: "ada", aud: "b"}, {secret: SECRET});
      expect((await hsVerifier({audience: ["a", "b"]}).resolve(token))?.name).toBe("ada");
    });

    it("should reject a wrong audience", () => {
      const token = signJwt({sub: "ada", aud: "a"}, {secret: SECRET});
      expect(() => hsVerifier({audience: "b"}).verify(token)).toThrow(/audience mismatch/);
    });

    it("should reject a missing audience when one is expected", () => {
      const token = signJwt({sub: "ada"}, {secret: SECRET});
      expect(() => hsVerifier({audience: "b"}).verify(token)).toThrow(/audience mismatch/);
    });

    it("should reject a non numeric exp or nbf", () => {
      expect(() => hsVerifier().verify(signJwt({sub: "a", exp: "soon" as any}, {secret: SECRET})))
        .toThrow(/exp must be a number/);
      expect(() => hsVerifier().verify(signJwt({sub: "a", nbf: "later" as any}, {secret: SECRET})))
        .toThrow(/nbf must be a number/);
    });
  });

  describe("malformed input", () => {

    it("should reject the wrong number of parts", () => {
      for (const token of ["", "a", "a.b", "a.b.c.d"]) {
        expect(() => hsVerifier().verify(token)).toThrow(JwtError);
      }
    });

    it("should reject a part that is not base64url", () => {
      expect(() => hsVerifier().verify("!!!.???.###")).toThrow(/not valid base64url/);
    });

    it("should reject a header that is not JSON", () => {
      const token = `${base64urlEncode("not json")}.${base64urlEncode("{}")}.c2ln`;
      expect(() => hsVerifier().verify(token)).toThrow(/header is not valid JSON/);
    });

    it("should reject a header without alg", () => {
      const token = forge({typ: "JWT"}, {sub: "ada"}, "c2ln");
      expect(() => hsVerifier().verify(token)).toThrow(/no alg/);
    });

    it("should reject a payload that is an array", () => {
      const header = base64urlEncode(JSON.stringify({alg: "HS256"}));
      const payload = base64urlEncode(JSON.stringify([1, 2]));
      const signature = base64urlEncode(createHmac("sha256", SECRET).update(`${header}.${payload}`).digest());
      expect(() => hsVerifier().verify(`${header}.${payload}.${signature}`)).toThrow(/not a JSON object/);
    });

    it("should reject a signature that is not base64url", () => {
      const header = base64urlEncode(JSON.stringify({alg: "HS256"}));
      const payload = base64urlEncode(JSON.stringify({sub: "ada"}));
      expect(() => hsVerifier().verify(`${header}.${payload}.!!!`)).toThrow(/signature/);
    });

    it("should reject an RS token when the configured key is unusable", () => {
      /** a malformed PEM must answer "not verified", not throw out of the verifier */
      const verifier = new JwtVerifier({algorithms: ["RS256"], publicKey: "not-a-key", now: () => NOW});
      const token = signJwt({sub: "ada"}, {algorithm: "RS256", privateKey: RSA_PRIVATE, expiresIn: 60});
      expect(() => verifier.verify(token)).toThrow(/signature/);
    });

    it("should reject a signature of the wrong length", () => {
      const header = base64urlEncode(JSON.stringify({alg: "HS256"}));
      const payload = base64urlEncode(JSON.stringify({sub: "ada"}));
      expect(() => hsVerifier().verify(`${header}.${payload}.c2ln`)).toThrow(/signature/);
    });
  });

  describe("identity mapping", () => {

    it("should reject a token without a subject", async () => {
      const token = signJwt({grants: []}, {secret: SECRET, expiresIn: 60});
      expect(await hsVerifier().resolve(token)).toBeNull();
    });

    it("should use a custom grants claim", async () => {
      const token = signJwt({sub: "ada", scope: ["ROLE_A"]}, {secret: SECRET, expiresIn: 60});
      const identity = await hsVerifier({grantsClaim: "scope"}).resolve(token);
      expect(identity?.grants).toEqual(["ROLE_A"]);
    });

    it("should add a role prefix when configured", async () => {
      const token = signJwt({sub: "ada", grants: ["ADMIN", "ROLE_USER"]}, {secret: SECRET, expiresIn: 60});
      const identity = await hsVerifier({rolePrefix: "ROLE_"}).resolve(token);
      expect(identity?.grants).toEqual(["ROLE_ADMIN", "ROLE_USER"]);
    });

    it("should ignore a non array grants claim and a non object attributes claim", async () => {
      const token = signJwt({sub: "ada", grants: "ROLE_A", attributes: [1, 2]}, {secret: SECRET, expiresIn: 60});
      const identity = await hsVerifier().resolve(token);
      expect(identity?.grants).toEqual([]);
      expect(identity?.attributes).toEqual({});
    });

    it("should let mapClaims override the default mapping", async () => {
      const token = signJwt({sub: "ada", email: "ada@example.com"}, {secret: SECRET, expiresIn: 60});
      const identity = await hsVerifier({
        mapClaims: (claims: any) => ({name: claims.email, grants: ["ROLE_EMAIL"], authenticated: true})
      }).resolve(token);
      expect(identity?.name).toBe("ada@example.com");
      expect(identity?.grants).toEqual(["ROLE_EMAIL"]);
    });

    it("should use a custom attributes claim", async () => {
      const token = signJwt({sub: "ada", ctx: {tenant: "acme"}}, {secret: SECRET, expiresIn: 60});
      const identity = await hsVerifier({attributesClaim: "ctx"}).resolve(token);
      expect(identity?.attributes).toEqual({tenant: "acme"});
    });

    it("should map an already verified token without a header", async () => {
      const verifier = hsVerifier();
      const identity = await verifier.toIdentity({sub: "ada", grants: ["ROLE_A"]});
      expect(identity.name).toBe("ada");
      expect(identity.grants).toEqual(["ROLE_A"]);
    });

    it("should carry issuedAt and expiresAt in milliseconds", async () => {
      const token = signJwt({sub: "ada", iat: NOW, exp: NOW + 60}, {secret: SECRET});
      const identity = await hsVerifier().resolve(token);
      expect(identity?.issuedAt).toBe(NOW * 1000);
      expect(identity?.expiresAt).toBe((NOW + 60) * 1000);
    });
  });

  describe("integration with an authenticator", () => {

    it("should plug into DefaultAuthenticator and reject a bad token", async () => {
      const authenticator = new DefaultAuthenticator([new JwtTokenChecker(hsVerifier())]);
      const good = signJwt({sub: "ada", grants: ["article:write"]}, {secret: SECRET, expiresIn: 60});
      expect((await authenticator.authenticate({kind: "token", value: good}))?.name).toBe("ada");
      expect(await authenticator.authenticate({kind: "token", value: "nope"})).toBeNull();
    });

    it("should expose the token kind", () => {
      expect(new JwtTokenChecker(hsVerifier()).supports("token")).toBe(true);
      expect(new JwtTokenChecker(hsVerifier()).supports("login")).toBe(false);
    });
  });
});

describe("signJwt", () => {

  it("should require options, so a bare call fails clearly", () => {
    expect(() => signJwt({sub: "ada"})).toThrow(/requires a secret/);
  });

  it("should default to HS256 and add iat and exp", () => {
    const token = signJwt({sub: "ada"}, {secret: SECRET, expiresIn: 60, issuedAt: 0});
    const header = JSON.parse(base64urlDecodeString(token.split(".")[0]));
    const payload = JSON.parse(base64urlDecodeString(token.split(".")[1]));
    expect(header.alg).toBe("HS256");
    expect(header.typ).toBe("JWT");
    expect(payload.exp - payload.iat).toBe(60);
  });

  it("should not overwrite an explicit exp or iat", () => {
    const token = signJwt({sub: "ada", exp: 12345, iat: 999}, {secret: SECRET, expiresIn: 60});
    const payload = JSON.parse(base64urlDecodeString(token.split(".")[1]));
    expect(payload.exp).toBe(12345);
    expect(payload.iat).toBe(999);
  });

  it("should merge extra header fields", () => {
    const token = signJwt({sub: "ada"}, {secret: SECRET, header: {kid: "k1"}});
    expect(JSON.parse(base64urlDecodeString(token.split(".")[0])).kid).toBe("k1");
  });

  it("should refuse an unusable configuration", () => {
    expect(() => signJwt({}, {algorithm: "none", secret: SECRET})).toThrow(/cannot sign/);
    expect(() => signJwt({}, {algorithm: "HS256"})).toThrow(/requires a secret/);
    expect(() => signJwt({}, {algorithm: "RS256"})).toThrow(/requires a privateKey/);
    expect(() => signJwt(null as any, {secret: SECRET})).toThrow(/claims must be an object/);
  });
});
