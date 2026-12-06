import {parseCookies, serializeCookie} from "./cookies";

describe("parseCookies", () => {

  it("should read several pairs", () => {
    expect(parseCookies("a=1; b=2")).toEqual({a: "1", b: "2"});
  });

  it("should return nothing for a missing header", () => {
    expect(parseCookies(undefined)).toEqual({});
    expect(parseCookies("")).toEqual({});
  });

  it("should keep the first value of a repeated name", () => {
    expect(parseCookies("a=1; a=2")).toEqual({a: "1"});
  });

  it("should keep an `=` inside the value", () => {
    expect(parseCookies("token=abc==def")).toEqual({token: "abc==def"});
  });

  it("should skip a pair without a name or a separator", () => {
    expect(parseCookies("=1; broken; ok=2")).toEqual({ok: "2"});
  });

  it("should decode a percent escape", () => {
    expect(parseCookies("name=a%20b")).toEqual({name: "a b"});
  });

  it("should leave a malformed escape as it is", () => {
    expect(parseCookies("name=50%")).toEqual({name: "50%"});
  });

  it("should tolerate surrounding whitespace", () => {
    expect(parseCookies("  a = 1 ;  b=2  ")).toEqual({a: "1", b: "2"});
  });
});

describe("serializeCookie", () => {

  it("should write the minimum set of attributes", () => {
    expect(serializeCookie("csrf", "abc")).toBe("csrf=abc; Path=/; SameSite=Lax");
  });

  it("should default SameSite to lax", () => {
    /** the default is what stops the classic cross-site form POST */
    expect(serializeCookie("a", "b")).toContain("SameSite=Lax");
  });

  it("should write every attribute when asked", () => {
    expect(serializeCookie("a", "b", {path: "/api", maxAge: 60, sameSite: "strict", secure: true, httpOnly: true}))
      .toBe("a=b; Path=/api; Max-Age=60; SameSite=Strict; Secure; HttpOnly");
  });

  it("should capitalise sameSite whatever casing is passed", () => {
    expect(serializeCookie("a", "b", {sameSite: "none"})).toContain("SameSite=None");
  });

  it("should floor a fractional maxAge", () => {
    expect(serializeCookie("a", "b", {maxAge: 60.9})).toContain("Max-Age=60");
  });

  it("should encode a value that needs it", () => {
    expect(serializeCookie("a", "x y")).toBe("a=x%20y; Path=/; SameSite=Lax");
  });

  it("should reject a value that could split the header", () => {
    expect(() => serializeCookie("a", "b\r\nSet-Cookie: c=d")).toThrow(/forbidden character/);
    expect(() => serializeCookie("a", "b;c")).toThrow(/forbidden character/);
  });

  it("should reject an invalid cookie name", () => {
    expect(() => serializeCookie("a b", "c")).toThrow(/not a valid cookie name/);
    expect(() => serializeCookie("", "c")).toThrow(/not a valid cookie name/);
  });

  it("should round-trip through parseCookies", () => {
    const header = serializeCookie("csrf", "abc123", {maxAge: 10});
    expect(parseCookies(header.split("; ")[0])).toEqual({csrf: "abc123"});
  });
});
