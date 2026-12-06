import {CsrfConfig, csrfCookieHeader, csrfTokenOf, originAllowed, verifyCsrf} from "./csrf";

const TOKEN = "a".repeat(64);

function configOf(overrides: Partial<CsrfConfig> = {}): CsrfConfig {
  return {cookie: {name: "csrf"}, ...overrides};
}

function requestOf(headers: Record<string, string>, method = "POST"): {headers: Record<string, string>; method: string} {
  return {headers, method};
}

describe("csrfTokenOf", () => {

  it("should issue a token when there is no cookie", () => {
    const {token, issued} = csrfTokenOf(configOf(), {});
    expect(issued).toBe(true);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
  });

  it("should reuse a well formed cookie", () => {
    const {token, issued} = csrfTokenOf(configOf(), {csrf: TOKEN});
    expect(issued).toBe(false);
    expect(token).toBe(TOKEN);
  });

  it("should replace a malformed cookie", () => {
    /** a value of the wrong length cannot come from this package, so it is not trusted */
    expect(csrfTokenOf(configOf(), {csrf: "short"}).issued).toBe(true);
    expect(csrfTokenOf(configOf(), {csrf: "z".repeat(64)}).issued).toBe(true);
  });

  it("should honour a custom length", () => {
    const {token} = csrfTokenOf(configOf({tokenLength: 16}), {});
    expect(token).toMatch(/^[0-9a-f]{32}$/);
  });

  it("should read a custom cookie name", () => {
    const config = configOf({cookie: {name: "xsrf"}});
    expect(csrfTokenOf(config, {xsrf: TOKEN}).issued).toBe(false);
  });
});

describe("csrfCookieHeader", () => {

  it("should be readable by script so the page can echo it", () => {
    const header = csrfCookieHeader(configOf(), TOKEN);
    expect(header).toContain("csrf=");
    expect(header).toContain("SameSite=Lax");
    /** HttpOnly would make the double-submit token unreadable and the scheme impossible */
    expect(header).not.toContain("HttpOnly");
  });

  it("should fall back to the safe defaults when the cookie config omits them", () => {
    const header = csrfCookieHeader(configOf({cookie: {name: "plain"}}), TOKEN);
    expect(header).toContain("SameSite=Lax");
    expect(header).not.toContain("HttpOnly");
    expect(header).toContain("Path=/");
  });

  it("should keep an explicitly disabled httpOnly", () => {
    /** `httpOnly: false` is the same as the default, but it must not be turned back on */
    expect(csrfCookieHeader(configOf({cookie: {name: "csrf", httpOnly: false}}), TOKEN)).not.toContain("HttpOnly");
  });

  it("should honour the cookie attributes", () => {
    const header = csrfCookieHeader(configOf({cookie: {name: "xsrf", secure: true, path: "/api", maxAge: 30}}), TOKEN);
    expect(header).toContain("xsrf=");
    expect(header).toContain("Secure");
    expect(header).toContain("Path=/api");
    expect(header).toContain("Max-Age=30");
  });
});

describe("originAllowed", () => {

  it("should compare against the request host by default", () => {
    expect(originAllowed(configOf(), "https://api.test", "api.test")).toBe(true);
    expect(originAllowed(configOf(), "http://api.test", "api.test")).toBe(true);
    expect(originAllowed(configOf(), "https://other.test", "api.test")).toBe(false);
  });

  it("should trust the origin when there is no host to compare", () => {
    expect(originAllowed(configOf(), "https://api.test")).toBe(true);
  });

  it("should match a regular expression in the explicit list", () => {
    const config = configOf({allowedOrigins: [/^https:\/\/[a-z]+\.test$/]});
    expect(originAllowed(config, "https://app.test", "api.test")).toBe(true);
    expect(originAllowed(config, "https://app.evil.com", "api.test")).toBe(false);
  });

  it("should prefer an explicit list", () => {
    const config = configOf({allowedOrigins: ["https://app.test"]});
    expect(originAllowed(config, "https://app.test", "api.test")).toBe(true);
    expect(originAllowed(config, "https://api.test", "api.test")).toBe(false);
  });
});

describe("verifyCsrf", () => {

  it("should not check a safe method", () => {
    expect(verifyCsrf(configOf(), requestOf({}, "GET"), {})).toEqual({ok: true});
  });

  it("should accept a matching token", () => {
    const verdict = verifyCsrf(
      configOf(),
      requestOf({origin: "https://api.test", host: "api.test", "x-csrf-token": TOKEN}),
      {csrf: TOKEN}
    );
    expect(verdict.ok).toBe(true);
  });

  it("should reject a missing token", () => {
    const verdict = verifyCsrf(configOf(), requestOf({origin: "https://api.test", host: "api.test"}), {csrf: TOKEN});
    expect(verdict).toEqual({ok: false, reason: "missing csrf token"});
  });

  it("should reject a missing cookie", () => {
    const verdict = verifyCsrf(
      configOf(),
      requestOf({origin: "https://api.test", host: "api.test", "x-csrf-token": TOKEN}),
      {}
    );
    expect(verdict).toEqual({ok: false, reason: "missing csrf cookie"});
  });

  it("should reject a token that does not match", () => {
    const verdict = verifyCsrf(
      configOf(),
      requestOf({origin: "https://api.test", host: "api.test", "x-csrf-token": "b".repeat(64)}),
      {csrf: TOKEN}
    );
    expect(verdict).toEqual({ok: false, reason: "invalid csrf token"});
  });

  it("should not throw on a token of the wrong length", () => {
    /** `timingSafeEqual` throws on a length mismatch, so the length is compared first */
    const verdict = verifyCsrf(
      configOf(),
      requestOf({origin: "https://api.test", host: "api.test", "x-csrf-token": "short"}),
      {csrf: TOKEN}
    );
    expect(verdict).toEqual({ok: false, reason: "invalid csrf token"});
  });

  it("should reject a cross-origin request", () => {
    const verdict = verifyCsrf(
      configOf(),
      requestOf({origin: "https://evil.test", host: "api.test", "x-csrf-token": TOKEN}),
      {csrf: TOKEN}
    );
    expect(verdict).toEqual({ok: false, reason: 'cross-origin request from "https://evil.test"'});
  });

  it("should report the origin before a missing token", () => {
    /** a cross-site form POST carries no token, and naming that would hide the real reason */
    const verdict = verifyCsrf(configOf(), requestOf({origin: "https://evil.test", host: "api.test"}), {});
    expect(verdict.reason).toMatch(/cross-origin/);
  });

  it("should fall back to the referer", () => {
    const verdict = verifyCsrf(
      configOf(),
      requestOf({referer: "https://api.test/form", host: "api.test", "x-csrf-token": TOKEN}),
      {csrf: TOKEN}
    );
    expect(verdict.ok).toBe(true);
  });

  it("should reject a cross-origin referer", () => {
    const verdict = verifyCsrf(
      configOf(),
      requestOf({referer: "https://evil.test/f", host: "api.test", "x-csrf-token": TOKEN}),
      {csrf: TOKEN}
    );
    expect(verdict.reason).toMatch(/cross-origin/);
  });

  it("should reject a request with neither origin nor referer", () => {
    const verdict = verifyCsrf(configOf(), requestOf({"x-csrf-token": TOKEN}), {csrf: TOKEN});
    expect(verdict).toEqual({ok: false, reason: "missing origin"});
  });

  it("should skip the origin check when disabled", () => {
    const verdict = verifyCsrf(
      configOf({checkOrigin: false}),
      requestOf({"x-csrf-token": TOKEN}),
      {csrf: TOKEN}
    );
    expect(verdict.ok).toBe(true);
  });

  it("should use an explicit origin list", () => {
    const config = configOf({allowedOrigins: ["https://app.test"]});
    const verdict = verifyCsrf(
      config,
      requestOf({origin: "https://app.test", host: "api.test", "x-csrf-token": TOKEN}),
      {csrf: TOKEN}
    );
    expect(verdict.ok).toBe(true);
  });

  it("should read a custom header and cookie name", () => {
    const config = configOf({header: "x-xsrf", cookie: {name: "xsrf"}});
    const verdict = verifyCsrf(
      config,
      requestOf({origin: "https://api.test", host: "api.test", "x-xsrf": TOKEN}),
      {xsrf: TOKEN}
    );
    expect(verdict.ok).toBe(true);
  });

  it("should read the header whatever its casing", () => {
    const verdict = verifyCsrf(
      configOf(),
      requestOf({origin: "https://api.test", host: "api.test", "X-CSRF-Token": TOKEN}),
      {csrf: TOKEN}
    );
    expect(verdict.ok).toBe(true);
  });

  it("should honour a narrowed method list", () => {
    const config = configOf({methods: ["DELETE"]});
    expect(verifyCsrf(config, requestOf({}, "POST"), {}).ok).toBe(true);
    expect(verifyCsrf(config, requestOf({}, "DELETE"), {}).ok).toBe(false);
  });
});
