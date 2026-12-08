import {createModuleInjector, RootModule} from "@typeix/resty";
import {buildGuards, DefaultAuthenticator, identityOf} from "@typeix/resty-security";
import {KafkaController} from "../decorators/controller";
import {Topic} from "../decorators/handlers";
import {KafkaBody} from "../decorators/params";
import {getKafkaDefinitions} from "../helpers/discovery";
import {MemoryBroker} from "../transport/memory";
import {KafkaGroup} from "../server/group";
import {KafkaInterceptor, KafkaInterceptorContext} from "../server/interceptors";
import {credentialOf, guard, guardScope, guardsFrom} from "./guard";

/** resolve after the pending microtasks, so a delivery had a chance to happen */
function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 5));
}

/** the bodies a handler received */
const handled: Array<string> = [];

/** resolves `"valid"` to a reader of the orders topic, everything else to anonymous */
function authenticator(): DefaultAuthenticator {
  return new DefaultAuthenticator([{
    supports: kind => kind === "token",
    check: async value => value === "valid" ? identityOf({name: "ada", grants: ["orders:read"]}) : null
  }]);
}

function controlled(interceptors: Array<KafkaInterceptor>): Array<Function> {
  @KafkaController({groupId: "secured", fromBeginning: true, interceptors})
  class SecuredController {
    @Topic("orders.created")
    async handle(@KafkaBody() body: unknown): Promise<void> {
      handled.push(String(body));
    }
  }
  return [SecuredController];
}

/**
 * Start a group over the broker.
 * @param controllers the controllers
 * @param broker the broker
 */
async function start(controllers: Array<Function>, broker: MemoryBroker): Promise<KafkaGroup> {
  @RootModule({shared_providers: [], controllers})
  class Application {
  }
  const {moduleInjector} = await createModuleInjector(Application);
  const definitions = getKafkaDefinitions(moduleInjector).filter(item => item.groupId === "secured");
  const transport = broker.transport();
  const group = new KafkaGroup("secured", definitions, {
    moduleInjector,
    transport,
    config: {deserializer: "buffer", retry: {attempts: 3, backoff: {initial: 1, max: 1, factor: 1}}}
  });
  await group.start(await transport.topics());
  return group;
}

/** a deterministic interceptor context */
function contextWith(headers: Record<string, string> = {}): KafkaInterceptorContext {
  return {
    path: "/orders.created",
    topic: "orders.created",
    partition: 0,
    offset: "0",
    headers,
    attempt: 1,
    message: {
      topic: "orders.created",
      partition: 0,
      offset: "0",
      key: null,
      value: Buffer.from("one"),
      headers: {},
      timestamp: "0"
    }
  };
}

beforeEach(() => {
  handled.length = 0;
});

describe("credentialOf", () => {

  it("should strip the bearer prefix", () => {
    expect(credentialOf(contextWith({authorization: "Bearer abc"}))).toEqual({kind: "token", value: "abc"});
  });

  it("should treat a missing header as a guest", () => {
    expect(credentialOf(contextWith())).toEqual({kind: "guest", value: ""});
  });

  it("should keep a value without the prefix as a token", () => {
    /** a producer that already stripped the prefix should still be identifiable */
    expect(credentialOf(contextWith({authorization: "abc"}))).toEqual({kind: "token", value: "abc"});
  });

  it("should read a custom header", () => {
    expect(credentialOf(contextWith({"x-token": "Bearer abc"}), {tokenHeader: "x-token"}))
      .toEqual({kind: "token", value: "abc"});
  });
});

describe("guardScope", () => {

  it("should expose the topic as a path and CONSUME as the method", () => {
    const scope = guardScope(contextWith({"x-tenant": "acme"}), identityOf({name: "ada"}));
    expect(scope.path).toBe("/orders.created");
    expect(scope.method).toBe("CONSUME");
    expect((scope.headers as any)["x-tenant"]).toBe("acme");
  });
});

describe("guard", () => {

  it("should let a record through when the rule holds", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"), {headers: {authorization: "Bearer valid"}});
    const group = await start(
      controlled([guard("may('orders:read')", {authenticator: authenticator()})]),
      broker
    );
    await settle();

    expect(handled).toEqual(["one"]);
    expect(broker.records("orders.created.dlt")).toEqual([]);
    await group.stop();
  });

  it("should dead-letter a record the rule refuses without burning the retry budget", async () => {
    /** the same record with the same headers fails forever, so one attempt is the whole budget */
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"), {headers: {authorization: "Bearer wrong"}});
    const group = await start(
      controlled([guard("may('orders:read')", {authenticator: authenticator()})]),
      broker
    );
    await settle();

    expect(handled).toEqual([]);
    expect(broker.records("orders.created.dlt").map(item => item.value)).toEqual(["one"]);
    await group.stop();
  });

  it("should refuse an anonymous caller for a rule that needs an identity", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"));
    const group = await start(controlled([guard("identified()")]), broker);
    await settle();

    expect(handled).toEqual([]);
    expect(broker.records("orders.created.dlt")).toHaveLength(1);
    await group.stop();
  });

  it("should allow an anonymous caller when the rule only needs open access", async () => {
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"));
    const group = await start(controlled([guard("allow()")]), broker);
    await settle();
    expect(handled).toEqual(["one"]);
    await group.stop();
  });

  it("should parse the rule at construction, so a typo fails at boot", () => {
    expect(() => guard("nonsense('x')")).toThrow();
  });

  it("should adapt a guard builder", async () => {
    /** an application that already declares its rules once can reuse them for topics */
    const builder = buildGuards(guards => guards.match(["/orders.*"], "may('orders:read')"));
    const broker = new MemoryBroker({partitions: 1});
    broker.append("orders.created", Buffer.from("one"), {headers: {authorization: "Bearer valid"}});
    const group = await start(
      controlled([guardsFrom(builder, {authenticator: authenticator()})]),
      broker
    );
    await settle();
    expect(handled).toEqual(["one"]);
    await group.stop();
  });
});
