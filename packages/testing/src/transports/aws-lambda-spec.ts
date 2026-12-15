import {Inject, Injectable, Logger, RootModule, Router} from "@typeix/resty";
import {GET, Controller} from "@typeix/resty";
import {lambdaServer} from "@typeix/resty-aws-lambda";
/**
 * Finding A-1: the package index declares only lambdaServer, isGatewayProxyAuthEvent and
 * isGatewayProxyEvent, so the event/context decorators are reached through the built module.
 */
import {LambdaContext, LambdaEvent} from "@typeix/resty-aws-lambda/dist/decorators/lambda";
import {settle} from "../helpers/http";

let stateInstances = 0;

@Injectable()
class InvocationState {
  readonly instanceId = ++stateInstances;
  id = "";
}

@Injectable()
class WarmState {
  calls = 0;
}

@Controller({path: "/", providers: [InvocationState]})
class LambdaController {
  @Inject() state: InvocationState;
  @Inject() warm: WarmState;

  @LambdaEvent() event: any;
  @LambdaContext() context: any;

  @GET("/work")
  work(): object {
    this.state.id = String(this.event.queryStringParameters?.id ?? "");
    this.warm.calls += 1;
    return {
      id: this.state.id,
      instanceId: this.state.instanceId,
      calls: this.warm.calls,
      requestId: this.context.awsRequestId
    };
  }
}

@RootModule({
  shared_providers: [WarmState],
  providers: [
    {
      provide: Logger,
      useFactory: () => new Logger({options: {level: "error"}})
    },
    Router
  ],
  controllers: [LambdaController]
})
class LambdaApplication {
}

interface LambdaReply {
  statusCode: number;
  body: string;
  headers: Record<string, any>;
}

function eventOf(id: string): any {
  return {
    body: null,
    headers: {},
    multiValueHeaders: {},
    httpMethod: "GET",
    isBase64Encoded: false,
    path: "/work",
    pathParameters: null,
    queryStringParameters: {id},
    multiValueQueryStringParameters: {id: [id]},
    stageVariables: null,
    resource: "/",
    requestContext: {
      resourceId: "resource",
      requestId: `request-${id}`,
      apiId: "api",
      resourcePath: "/",
      httpMethod: "GET",
      path: "/work",
      stage: "test",
      accountId: "account",
      requestTimeEpoch: Date.now(),
      identity: {},
      authorizer: {}
    }
  };
}

function invoke(handler: any, id: string): Promise<LambdaReply> {
  return new Promise((resolve, reject) => {
    handler(eventOf(id), {awsRequestId: `ctx-${id}`}, (error: any, data: any) => {
      if (error) {
        reject(error);
      } else {
        resolve(data);
      }
    });
  });
}

describe("AWS Lambda transport isolation", () => {

  beforeEach(() => {
    stateInstances = 0;
  });

  it("should isolate invocation state across warm container invocations", async () => {
    const handler = await lambdaServer(LambdaApplication);
    const first = await invoke(handler, "first");
    const second = await invoke(handler, "second");
    const third = await invoke(handler, "third");

    const bodies = [first, second, third].map(reply => JSON.parse(reply.body));
    expect(bodies.map(body => body.id)).toEqual(["first", "second", "third"]);
    expect(bodies.map(body => body.requestId)).toEqual(["ctx-first", "ctx-second", "ctx-third"]);
    expect(new Set(bodies.map(body => body.instanceId)).size).toBe(3);

    /** the process-scoped provider is retained across invocations in a warm container */
    expect(bodies.map(body => body.calls)).toEqual([1, 2, 3]);
    expect(stateInstances).toBe(3);
  });

  it("should keep concurrent handler invocations isolated", async () => {
    const handler = await lambdaServer(LambdaApplication);
    const ids = Array.from({length: 20}, (_, index) => `parallel-${index}`);
    const replies = await Promise.all(ids.map(id => invoke(handler, id)));
    const bodies = replies.map(reply => JSON.parse(reply.body));
    for (let index = 0; index < ids.length; index += 1) {
      expect(bodies[index].id).toBe(ids[index]);
      expect(bodies[index].requestId).toBe(`ctx-${ids[index]}`);
    }
    expect(new Set(bodies.map(body => body.instanceId)).size).toBe(ids.length);
    await settle(10);
  });

  it("should return a gateway proxy response for a gateway event", async () => {
    const handler = await lambdaServer(LambdaApplication);
    const reply = await invoke(handler, "gateway");
    expect(reply.statusCode).toBe(200);
    expect(JSON.parse(reply.body)).toMatchObject({id: "gateway", requestId: "ctx-gateway"});
  });
});
