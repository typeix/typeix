import {createServer, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Controller, GET, POST, pipeServer, RootModule} from "@typeix/resty";
import {SecurityConfiguration} from "../config/security-configuration";

@Controller({path: "/forms"})
class FormsController {
  @GET()
  read(): object {
    return {ok: true};
  }

  @POST()
  create(): object {
    return {created: true};
  }
}

interface Response {
  status: number;
  headers: Record<string, string | Array<string> | undefined>;
  body: any;
}

function call(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({port, path, method, headers}, (response: IncomingMessage) => {
      const chunks: Array<Buffer> = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({
          status: response.statusCode!,
          headers: response.headers,
          body: text === "" ? undefined : safeJson(text)
        });
      });
    });
    request.on("error", reject);
    if (body !== undefined) {
      request.write(body);
    }
    request.end();
  });
}

function safeJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function cookieOf(headers: Record<string, string | Array<string> | undefined>): string {
  const raw = headers["set-cookie"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return (value ?? "").split(";")[0];
}

async function withCsrf(body: (port: number) => Promise<void>): Promise<void> {
  @SecurityConfiguration({
    csrf: {},
    guards: guards => guards.anyRequest("allow()")
  })
  @RootModule({shared_providers: [], controllers: [FormsController]})
  class Application {
  }
  const server = createServer();
  await pipeServer(server, Application);
  await new Promise<void>(resolve => server.listen(0, () => resolve()));
  const port = (server.address() as AddressInfo).port;
  try {
    await body(port);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe("csrf on a real server", () => {

  it("should issue a token on a safe method", async () => {
    await withCsrf(async port => {
      const response = await call(port, "GET", "/forms", {host: "api.test"});
      expect(response.status).toBe(200);
      const setCookie = response.headers["set-cookie"] as Array<string>;
      expect(Array.isArray(setCookie) ? setCookie.join(";") : setCookie).toContain("csrf=");
      expect(Array.isArray(setCookie) ? setCookie.join(";") : setCookie).toContain("SameSite=Lax");
    });
  });

  it("should not reissue a token that already exists", async () => {
    await withCsrf(async port => {
      const first = await call(port, "GET", "/forms", {host: "api.test"});
      const jar = cookieOf(first.headers);
      const second = await call(port, "GET", "/forms", {host: "api.test", cookie: jar});
      expect(second.headers["set-cookie"]).toBeUndefined();
    });
  });

  it("should accept a state-changing request with a matching token", async () => {
    await withCsrf(async port => {
      const issued = await call(port, "GET", "/forms", {host: "api.test"});
      const raw = issued.headers["set-cookie"] as Array<string>;
      const header = Array.isArray(raw) ? raw[0] : raw as string;
      const jar = header.split(";")[0];
      const token = jar.split("=")[1];
      const response = await call(port, "POST", "/forms", {
        host: "api.test",
        origin: "http://api.test",
        cookie: jar,
        "x-csrf-token": token,
        "content-type": "application/json"
      }, "{}");
      expect(response.status).toBe(200);
      expect(response.body).toEqual({created: true});
    });
  });

  it("should refuse a state-changing request without a token", async () => {
    await withCsrf(async port => {
      const issued = await call(port, "GET", "/forms", {host: "api.test"});
      const jar = cookieOf(issued.headers);
      const response = await call(port, "POST", "/forms", {
        host: "api.test",
        origin: "http://api.test",
        cookie: jar
      }, "{}");
      expect(response.status).toBe(403);
      expect(response.body.message).toMatch(/missing csrf token/);
    });
  });

  it("should refuse a cross-origin state-changing request", async () => {
    /** the classic attack: a cross-site form POST carries no token at all */
    await withCsrf(async port => {
      const issued = await call(port, "GET", "/forms", {host: "api.test"});
      const jar = cookieOf(issued.headers);
      const response = await call(port, "POST", "/forms", {
        host: "api.test",
        origin: "https://evil.test",
        cookie: jar
      }, "{}");
      expect(response.status).toBe(403);
      expect(response.body.message).toMatch(/cross-origin/);
    });
  });

  it("should refuse a state-changing request with no origin at all", async () => {
    await withCsrf(async port => {
      const issued = await call(port, "GET", "/forms", {host: "api.test"});
      const jar = cookieOf(issued.headers);
      const response = await call(port, "POST", "/forms", {host: "api.test", cookie: jar}, "{}");
      expect(response.status).toBe(403);
      expect(response.body.message).toMatch(/missing origin/);
    });
  });

  it("should allow a same-origin request through the referer", async () => {
    await withCsrf(async port => {
      const issued = await call(port, "GET", "/forms", {host: "api.test"});
      const raw = issued.headers["set-cookie"] as Array<string>;
      const header = Array.isArray(raw) ? raw[0] : raw as string;
      const jar = header.split(";")[0];
      const token = jar.split("=")[1];
      const response = await call(port, "POST", "/forms", {
        host: "api.test",
        referer: "http://api.test/forms",
        cookie: jar,
        "x-csrf-token": token
      }, "{}");
      expect(response.status).toBe(200);
    });
  });

  it("should not protect a safe method beyond issuing the token", async () => {
    await withCsrf(async port => {
      const response = await call(port, "GET", "/forms", {host: "api.test", origin: "https://evil.test"});
      expect(response.status).toBe(200);
    });
  });
});
