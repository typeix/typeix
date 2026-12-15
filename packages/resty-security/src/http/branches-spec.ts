import {createServer, IncomingMessage, request as httpRequest} from "http";
import {AddressInfo} from "net";
import {Controller, GET, pipeServer, RootModule} from "@typeix/resty";
import {createSecurityProviders, SecurityConfiguration} from "../config/security-configuration";

@Controller({path: "/y"})
class YController {
  @GET()
  read(): object {
    return {ok: true};
  }
}

function call(port: number, path: string, headers: Record<string, string> = {}): Promise<{status: number; headers: any}> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({port, path, headers}, (response: IncomingMessage) => {
      response.resume();
      response.on("end", () => resolve({status: response.statusCode!, headers: response.headers}));
    });
    request.on("error", reject);
    request.end();
  });
}

describe("branches a normal request cannot reach", () => {

  it("should skip the preflight registration when the Router is unreachable", () => {
    /** an injector whose `get` throws is what a hand-built chain looks like with no router bound */
    const factory: any = createSecurityProviders({
      cors: {origins: "*"},
      guards: builder => builder.anyRequest("allow()")
    });
    const throwing = {
      get: () => {
        throw new Error("No provider Router");
      }
    };
    expect(factory(throwing)).toBeTruthy();
  });

  it("should not duplicate a vary entry already present as a plain string", async () => {
    /**
     * `getHeader` answers a string when a single value was written before, and an array when
     * several were. Both shapes must merge without repeating `Origin`.
     */
    @SecurityConfiguration({cors: {origins: ["https://app.test"]}, guards: guards => guards.anyRequest("allow()")})
    @RootModule({shared_providers: [], controllers: [YController]})
    class App {
    }
    const server = createServer();
    await pipeServer(server, App);
    await new Promise<void>(resolve => server.listen(0, () => resolve()));
    const port = (server.address() as AddressInfo).port;
    try {
      await call(port, "/y", {origin: "https://app.test"});
      const second = await call(port, "/y", {origin: "https://app.test"});
      expect(second.headers.vary).toBe("Origin");
      expect(second.headers["access-control-allow-origin"]).toBe("https://app.test");
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
