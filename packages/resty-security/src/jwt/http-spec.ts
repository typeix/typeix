import {createServer, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Controller, GET, pipeServer, RootModule} from "@typeix/resty";
import {DefaultAuthenticator} from "../identity/checkers";
import {SecurityConfiguration} from "../config/security-configuration";
import {JwtTokenChecker, JwtVerifier, signJwt} from "./index";

const SECRET = "integration-test-secret-value-long-enough";
const ISSUER = "https://auth.example.com";

@Controller({path: "/protected"})
class ProtectedController {
  @GET()
  read(): object {
    return {secret: true};
  }
}

@Controller({path: "/admin"})
class AdminController {
  @GET()
  read(): object {
    return {admin: true};
  }
}

const authenticator = new DefaultAuthenticator()
  .add(new JwtTokenChecker(new JwtVerifier({
    algorithms: ["HS256"],
    secret: SECRET,
    issuer: ISSUER,
    audience: "api",
    /** a token about to expire is refused, so a client refreshes instead of failing mid request */
    minValidity: 5
  })));

@SecurityConfiguration({
  authenticator: {provide: DefaultAuthenticator, useFactory: () => authenticator},
  guards: guards => guards
    .match("/admin/**", "inGrant('ADMIN')")
    .anyRequest("identified()")
})
@RootModule({shared_providers: [], controllers: [ProtectedController, AdminController]})
class Application {
}

function get(port: number, path: string, token?: string): Promise<{status: number; body: any}> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = token === undefined ? {} : {authorization: `Bearer ${token}`};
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

describe("jwt over http", () => {

  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    await pipeServer(server, Application);
    port = await new Promise<number>(resolve => server.listen(0, () => {
      resolve((server.address() as AddressInfo).port);
    }));
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it("should allow a valid token", async () => {
    const token = signJwt({sub: "ada", grants: ["ROLE_USER"], iss: ISSUER, aud: "api"}, {
      secret: SECRET, expiresIn: 300
    });
    const response = await get(port, "/protected", token);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({secret: true});
  });

  it("should answer 401 without a token", async () => {
    expect((await get(port, "/protected")).status).toBe(401);
  });

  it("should answer 401 for a token signed with another secret", async () => {
    const token = signJwt({sub: "ada", iss: ISSUER, aud: "api"}, {secret: "wrong-secret", expiresIn: 300});
    expect((await get(port, "/protected", token)).status).toBe(401);
  });

  it("should answer 401 for an expired token", async () => {
    const token = signJwt({sub: "ada", iss: ISSUER, aud: "api", exp: Math.floor(Date.now() / 1000) - 10}, {
      secret: SECRET
    });
    expect((await get(port, "/protected", token)).status).toBe(401);
  });

  it("should answer 401 for a token that expires too soon", async () => {
    /** minValidity is 5 seconds, a token with 2 seconds left is refused */
    const token = signJwt({sub: "ada", iss: ISSUER, aud: "api"}, {secret: SECRET, expiresIn: 2});
    expect((await get(port, "/protected", token)).status).toBe(401);
  });

  it("should answer 401 for a wrong issuer or audience", async () => {
    const wrongIssuer = signJwt({sub: "ada", iss: "someone-else", aud: "api"}, {secret: SECRET, expiresIn: 300});
    expect((await get(port, "/protected", wrongIssuer)).status).toBe(401);
    const wrongAudience = signJwt({sub: "ada", iss: ISSUER, aud: "other"}, {secret: SECRET, expiresIn: 300});
    expect((await get(port, "/protected", wrongAudience)).status).toBe(401);
  });

  it("should answer 403 for a valid token without the grant", async () => {
    const token = signJwt({sub: "ada", grants: ["ROLE_USER"], iss: ISSUER, aud: "api"}, {
      secret: SECRET, expiresIn: 300
    });
    expect((await get(port, "/admin", token)).status).toBe(403);
  });

  it("should allow an admin token", async () => {
    const token = signJwt({sub: "root", grants: ["ROLE_ADMIN"], iss: ISSUER, aud: "api"}, {
      secret: SECRET, expiresIn: 300
    });
    const response = await get(port, "/admin", token);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({admin: true});
  });

  it("should answer 401 for a garbage authorization header", async () => {
    expect((await get(port, "/protected", "not-a-jwt")).status).toBe(401);
  });
});
