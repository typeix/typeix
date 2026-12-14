import {createServer, request as httpRequest} from "http";
import {Controller, GET, RootModule} from "../decorators";
import {pipeServer} from "./server";
import {isWebReadableStream, isWebResponse} from "@typeix/router";

@Controller({path: "/web"})
class WebController {
  @GET("/response")
  response(): any {
    return new Response(JSON.stringify({ok: true}), {
      status: 201,
      headers: {"content-type": "application/json", "x-test": "1"}
    });
  }

  @GET("/stream")
  stream(): any {
    const encoder = new TextEncoder();
    return new ReadableStream({
      start(controller): void {
        controller.enqueue(encoder.encode("a"));
        controller.enqueue(encoder.encode("b"));
        controller.close();
      }
    });
  }

  @GET("/empty")
  empty(): any {
    return new Response(null, {status: 204});
  }

  @GET("/json")
  json(): any {
    return {plain: true};
  }
}

@RootModule({shared_providers: [], controllers: [WebController]})
class WebApp {
}

function request(port: number, path: string): Promise<{status: number; headers: any; body: string}> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({port, path, method: "GET"}, res => {
      let body = "";
      res.on("data", chunk => body += chunk);
      res.on("end", () => resolve({status: res.statusCode as number, headers: res.headers, body}));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("native web responses", () => {

  let server: any;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    await pipeServer(server, WebApp);
    await new Promise<void>(resolve => server.listen(0, resolve));
    port = server.address().port;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it("should write a native Response status, headers and body", async () => {
    const result = await request(port, "/web/response");
    expect(result.status).toBe(201);
    expect(result.headers["x-test"]).toBe("1");
    expect(result.headers["content-type"]).toContain("application/json");
    expect(result.body).toBe(JSON.stringify({ok: true}));
  });

  it("should pump a ReadableStream return", async () => {
    const result = await request(port, "/web/stream");
    expect(result.status).toBe(200);
    expect(result.body).toBe("ab");
  });

  it("should support a bodyless Response", async () => {
    const result = await request(port, "/web/empty");
    expect(result.status).toBe(204);
    expect(result.body).toBe("");
  });

  it("should keep serialising ordinary objects", async () => {
    const result = await request(port, "/web/json");
    expect(JSON.parse(result.body)).toEqual({plain: true});
  });

  it("should recognise web values and ignore others", () => {
    expect(isWebResponse(new Response("x"))).toBe(true);
    expect(isWebResponse({status: 200})).toBe(false);
    expect(isWebResponse(null)).toBe(false);
    expect(isWebReadableStream(new ReadableStream())).toBe(true);
    expect(isWebReadableStream({})).toBe(false);
  });
});
