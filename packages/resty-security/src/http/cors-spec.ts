import {CorsConfig, allowsOrigin, corsHeaders} from "./cors";

function configOf(overrides: Partial<CorsConfig> = {}): CorsConfig {
  return {origins: ["https://app.test"], ...overrides};
}

describe("allowsOrigin", () => {

  it("should allow everything for a wildcard", () => {
    expect(allowsOrigin({origins: "*"}, "https://anything.test")).toBe(true);
  });

  it("should compare an exact origin", () => {
    expect(allowsOrigin(configOf(), "https://app.test")).toBe(true);
    expect(allowsOrigin(configOf(), "https://evil.test")).toBe(false);
  });

  it("should match a regular expression", () => {
    const config = configOf({origins: [/^https:\/\/[a-z]+\.test$/]});
    expect(allowsOrigin(config, "https://app.test")).toBe(true);
    expect(allowsOrigin(config, "https://app.evil.com")).toBe(false);
  });

  it("should accept one entry of a mixed list", () => {
    const config = configOf({origins: ["https://a.test", /^https:\/\/b\.test$/]});
    expect(allowsOrigin(config, "https://b.test")).toBe(true);
    expect(allowsOrigin(config, "https://c.test")).toBe(false);
  });
});

describe("corsHeaders", () => {

  it("should add nothing without an origin", () => {
    /** same-origin or a non-browser client: CORS does not apply */
    expect(corsHeaders(configOf(), undefined, "GET")).toBeNull();
    expect(corsHeaders(configOf(), "", "GET")).toBeNull();
  });

  it("should echo an allowed origin", () => {
    expect(corsHeaders(configOf(), "https://app.test", "GET")).toEqual({
      vary: "Origin",
      "access-control-allow-origin": "https://app.test"
    });
  });

  it("should answer a wildcard with `*`", () => {
    const headers = corsHeaders({origins: "*"}, "https://any.test", "GET");
    expect(headers?.["access-control-allow-origin"]).toBe("*");
  });

  it("should never answer `*` when credentials are allowed", () => {
    /** a browser refuses `*` on a credentialed request, so the origin has to be echoed */
    const headers = corsHeaders({origins: "*", credentials: true}, "https://any.test", "GET");
    expect(headers?.["access-control-allow-origin"]).toBe("https://any.test");
    expect(headers?.["access-control-allow-credentials"]).toBe("true");
  });

  it("should return only vary for a rejected origin", () => {
    expect(corsHeaders(configOf(), "https://evil.test", "GET")).toEqual({vary: "Origin"});
  });

  it("should add the preflight negotiation", () => {
    const headers = corsHeaders(configOf({maxAge: 600}), "https://app.test", "OPTIONS", {});
    expect(headers?.["access-control-allow-methods"]).toContain("POST");
    expect(headers?.["access-control-allow-headers"]).toBe("content-type, authorization");
    expect(headers?.["access-control-max-age"]).toBe("600");
  });

  it("should echo the headers a preflight asked for", () => {
    const headers = corsHeaders(configOf(), "https://app.test", "OPTIONS", {
      "access-control-request-headers": "x-trace, x-tenant"
    });
    expect(headers?.["access-control-allow-headers"]).toBe("x-trace, x-tenant");
  });

  it("should read the request headers whatever their casing", () => {
    const headers = corsHeaders(configOf(), "https://app.test", "OPTIONS", {
      "Access-Control-Request-Headers": "x-trace"
    });
    expect(headers?.["access-control-allow-headers"]).toBe("x-trace");
  });

  it("should honour a narrowed method and header list", () => {
    const headers = corsHeaders(
      configOf({methods: ["GET"], headers: ["authorization"]}),
      "https://app.test",
      "OPTIONS",
      {}
    );
    expect(headers?.["access-control-allow-methods"]).toBe("GET");
    expect(headers?.["access-control-allow-headers"]).toBe("authorization");
  });

  it("should expose the listed response headers", () => {
    const headers = corsHeaders(configOf({exposeHeaders: ["x-total", "x-page"]}), "https://app.test", "GET");
    expect(headers?.["access-control-expose-headers"]).toBe("x-total, x-page");
  });

  it("should omit expose-headers when the list is empty", () => {
    const headers = corsHeaders(configOf({exposeHeaders: []}), "https://app.test", "GET");
    expect(headers?.["access-control-expose-headers"]).toBeUndefined();
  });

  it("should not add preflight headers to a non OPTIONS request", () => {
    const headers = corsHeaders(configOf(), "https://app.test", "POST");
    expect(headers?.["access-control-allow-methods"]).toBeUndefined();
  });

  it("should not add max-age without a configured value", () => {
    const headers = corsHeaders(configOf(), "https://app.test", "OPTIONS", {});
    expect(headers?.["access-control-max-age"]).toBeUndefined();
  });
});
