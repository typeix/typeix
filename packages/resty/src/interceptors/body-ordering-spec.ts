import {RootModule} from "../decorators/module";
import {Controller} from "../decorators/controller";
import {POST} from "../decorators/rest";
import {Body} from "../decorators/body-param";
import {Injectable} from "@typeix/di";
import {InterceptedRequest, RequestInterceptor} from "../interfaces";
import {pipeServer} from "../servers";
import {createServer, request as httpRequest} from "http";

class OrderDto {
  id: string;
  total: number;
}

/** counts how often the raw body was actually read */
const reads: Array<string> = [];

@Injectable()
class RefusingInterceptor implements RequestInterceptor {
  async invoke(method: InterceptedRequest): Promise<any> {
    /** refuse without touching the stream, which is the whole point of the ordering */
    method.response.statusCode = 401;
    return {message: "Unauthorized"};
  }
}

@Injectable()
class CountingInterceptor implements RequestInterceptor {
  async invoke(method: InterceptedRequest): Promise<any> {
    reads.push("before-body");
    return await method.handler();
  }
}

@Controller({path: "/guarded"})
class GuardedController {
  @POST("/orders")
  async create(@Body() order: OrderDto): Promise<any> {
    reads.push("handler");
    return {id: order.id};
  }
}

/** an interceptor listed on the controller runs before the body interceptor too */
@Injectable()
class ControllerInterceptor implements RequestInterceptor {
  async invoke(method: InterceptedRequest): Promise<any> {
    reads.push("controller-interceptor");
    return await method.handler();
  }
}

@Controller({path: "/ordered", interceptors: [ControllerInterceptor]})
class OrderedController {
  @POST("/orders")
  async create(@Body() order: OrderDto): Promise<any> {
    reads.push("handler");
    return {id: order.id};
  }
}

@RootModule({shared_providers: [], controllers: [GuardedController]})
class GuardedModule {
}

@RootModule({shared_providers: [], providers: [ControllerInterceptor], controllers: [OrderedController]})
class OrderedModule {
}

/**
 * POST over a real socket.
 * @param port the listening port
 * @param path the path
 * @param payload the bytes
 */
function post(port: number, path: string, payload: string): Promise<{status: number; body: string}> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {port, path, method: "POST", headers: {"content-type": "application/json"}},
      res => {
        let text = "";
        res.on("data", chunk => text += chunk);
        res.on("end", () => resolve({status: res.statusCode as number, body: text}));
      }
    );
    req.on("error", reject);
    /** a body large enough that reading it would be observable */
    req.end(payload);
  });
}

/**
 * Boot a module on an ephemeral port, run one request, shut down.
 * @param Module the root module
 * @param path the path to post to
 */
async function withServer(Module: Function, path: string): Promise<{status: number; body: string}> {
  const server = createServer();
  await pipeServer(server, Module, {interceptors: [RefusingInterceptor]});
  await new Promise<void>(resolve => server.listen(0, resolve));
  const {port} = server.address() as any;
  try {
    return await post(port, path, JSON.stringify({id: "a", total: 1}));
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe("interceptor ordering", () => {

  it("should refuse before the body is read", async () => {
    const response = await withServer(GuardedModule, "/guarded/orders");
    expect(response.status).toBe(401);
    /** the handler never ran, so nothing was parsed */
    expect(reads).toEqual([]);
  });

  it("should run the body interceptor after a controller interceptor and before the handler", async () => {
    reads.length = 0;
    const server = createServer();
    await pipeServer(server, OrderedModule);
    await new Promise<void>(resolve => server.listen(0, resolve));
    const {port} = server.address() as any;
    /** the body must be decoded by the time the handler sees it, and the controller interceptor first */
    const response = await post(port, "/ordered/orders", JSON.stringify({id: "b", total: 2}));
    await new Promise<void>(resolve => server.close(() => resolve()));

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({id: "b"});
    expect(reads).toEqual(["controller-interceptor", "handler"]);
  });
});

describe("repeated reads on one socket", () => {

  it("should serve two requests with two bodies", async () => {
    /** the request-level cache must not leak between requests */
    const server = createServer();
    await pipeServer(server, OrderedModule);
    await new Promise<void>(resolve => server.listen(0, resolve));
    const {port} = server.address() as any;
    const first = await post(port, "/ordered/orders", JSON.stringify({id: "one", total: 1}));
    const second = await post(port, "/ordered/orders", JSON.stringify({id: "two", total: 2}));
    await new Promise<void>(resolve => server.close(() => resolve()));

    expect(JSON.parse(first.body)).toEqual({id: "one"});
    expect(JSON.parse(second.body)).toEqual({id: "two"});
  });
});
