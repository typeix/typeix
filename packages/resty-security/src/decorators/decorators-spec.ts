import {Injector} from "@typeix/di";
import {RouterError} from "@typeix/resty";
import {getAllMetadataForTarget} from "@typeix/metadata";
import {
  CurrentIdentity,
  Guard,
  GuardMethodInterceptor,
  GuardResult,
  Open,
  readGuardResultRule,
  readGuardRule
} from "./index";
import {IDENTITY, IdentityContext} from "../identity/context";
import {parseExpression} from "../expression/parser";
import {identityOf, guestIdentity} from "../identity/model";

const editor = identityOf({name: "ada", grants: ["ROLE_EDITOR"]});

class Scoped {
  handler(): string {
    return "ran";
  }
  result(): void {
    return undefined;
  }
  open(): string {
    return "open";
  }
}

(Guard("inGrant('EDITOR')") as any)(Scoped.prototype, "handler", undefined);
(GuardResult("result.owner == identity.name") as any)(Scoped.prototype, "result", undefined);
(Open() as any)(Scoped.prototype, "open", undefined);

function methodOf(identity: any, invoke: (...args: any[]) => any, args: any): any {
  const injector = new Injector();
  injector.set(IDENTITY, identity);
  return {
    invoke,
    invokeWithArgs: invoke,
    transform: (data: any) => data,
    injector,
    decoratorArgs: args,
    methodArgs: undefined
  };
}

describe("method rule decorators", () => {

  it("should reject something that is not a rule function", () => {
    /** a lambda cannot be malformed at declaration time, but the argument can be wrong */
    expect(() => Guard("permitAll()")).toThrow(/unknown rule function/);
    expect(() => GuardResult("hasRole('X')")).toThrow(/unknown rule function/);
  });

  it("should expose the parsed rule on the class metadata", () => {
    const metadata = getAllMetadataForTarget(Scoped);
    expect(readGuardRule(metadata, "handler")?.source).toBe("inGrant('EDITOR')");
    expect(readGuardResultRule(metadata, "result")?.source).toBe("result.owner == identity.name");
    expect(readGuardRule(metadata, "missing")).toBeUndefined();
  });

  it("should register the interceptor on the decorated method", () => {
    const record = getAllMetadataForTarget(Scoped).find(item => item.decorator === Guard);
    expect(record?.args?.Class).toBe(GuardMethodInterceptor);
    expect(record?.args?.args?.source).toBe("inGrant('EDITOR')");
  });

  it("should allow a handler when the rule holds", async () => {
    const interceptor = new GuardMethodInterceptor();
    const config = {expression: parseExpression("inGrant('EDITOR')"), source: "inGrant('EDITOR')"};
    const result = await interceptor.invoke(methodOf(editor, () => "ok", config));
    expect(result).toBe("ok");
  });

  it("should reject a handler when the rule fails", async () => {
    const interceptor = new GuardMethodInterceptor();
    const config = {expression: parseExpression("inGrant('EDITOR')"), source: "inGrant('EDITOR')"};
    await expect(interceptor.invoke(methodOf(guestIdentity(), () => "ok", config)))
      .rejects.toThrow(RouterError);
  });

  it("should not call the handler when the rule fails", async () => {
    const interceptor = new GuardMethodInterceptor();
    let called = false;
    const config = {expression: parseExpression("inGrant('EDITOR')"), source: "inGrant('EDITOR')"};
    await expect(interceptor.invoke(methodOf(guestIdentity(), () => {
      called = true;
      return "ok";
    }, config))).rejects.toThrow();
    expect(called).toBe(false);
  });

  it("should read the identity from the context when the value token is absent", async () => {
    const interceptor = new GuardMethodInterceptor();
    const injector = new Injector();
    const context = new IdentityContext();
    context.setIdentity(editor);
    injector.set("@typeix:security:identityContext", context);
    const config = {expression: parseExpression("identified()"), source: "identified()"};
    const result = await interceptor.invoke({
      invoke: () => "ok",
      invokeWithArgs: () => "ok",
      transform: (data: any) => data,
      injector,
      decoratorArgs: config
    } as any);
    expect(result).toBe("ok");
  });

  it("should treat a missing rule as allow", async () => {
    const interceptor = new GuardMethodInterceptor();
    const result = await interceptor.invoke(methodOf(guestIdentity(), () => "ok", undefined));
    expect(result).toBe("ok");
  });

  it("should check the result after the handler ran", async () => {
    const interceptor = new GuardMethodInterceptor();
    const config = {
      expression: parseExpression("result.owner == identity.name"),
      source: "result.owner == identity.name",
      isResult: true
    };
    const ok = await interceptor.invoke(methodOf(editor, () => ({owner: "ada"}), config));
    expect(ok).toEqual({owner: "ada"});
    await expect(interceptor.invoke(methodOf(editor, () => ({owner: "bob"}), config)))
      .rejects.toThrow(/Forbidden/);
  });

  /**
   * Regression guards for bugs that only a real request caught. Each one silently allowed a
   * guarded method or dropped its arguments, which is worse than an error.
   */
  describe("regressions", () => {

    it("should read the rule from decoratorArgs directly, not decoratorArgs.args", () => {
      /** di passes the third decorator argument straight through as `decoratorArgs` */
      const record = getAllMetadataForTarget(Scoped).find(item => item.decorator === Guard);
      const config = record?.args?.args;
      expect(typeof config.expression).toBe("object");
      expect(config.expression).toBeDefined();
    });

    it("should deny a guest through the real di wrapper", async () => {
      const {SyncInjector} = require("@typeix/di");
      const {verifyProvider} = require("@typeix/di");
      const injector = new SyncInjector();
      injector.set(IDENTITY, guestIdentity());
      const instance: any = injector.createAndResolve(verifyProvider(Scoped), []);
      await expect(async () => await instance.handler()).rejects.toThrow(/Forbidden/);
    });

    it("should allow an editor through the real di wrapper", async () => {
      const {SyncInjector} = require("@typeix/di");
      const {verifyProvider} = require("@typeix/di");
      const injector = new SyncInjector();
      injector.set(IDENTITY, editor);
      const instance: any = injector.createAndResolve(verifyProvider(Scoped), []);
      expect(await instance.handler()).toBe("ran");
    });

    it("should keep the handler arguments when the rule passes", async () => {
      /** invokeWithArgs() without arguments wiped them, so this pins the contract */
      class Echo {
        handler(value: string): string {
          return `got:${value}`;
        }
      }
      (Guard("allow()") as any)(Echo.prototype, "handler", undefined);
      const {SyncInjector, verifyProvider} = require("@typeix/di");
      const injector = new SyncInjector();
      injector.set(IDENTITY, editor);
      const instance: any = injector.createAndResolve(verifyProvider(Echo), []);
      expect(await instance.handler("x")).toBe("got:x");
    });
  });

  it("should bind the identity token as a handler parameter", () => {
    class Holder {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      read(who: any): void {
        return undefined;
      }
    }
    (CurrentIdentity() as any)(Holder.prototype, "read", 0);
    const record = getAllMetadataForTarget(Holder).find(item =>
      item.propertyKey === "read" && item.type === "parameter");
    expect(record?.args?.token).toBe(IDENTITY);
  });

  it("should not register a property binding, the chain runs too late for one", () => {
    /**
     * The identity is resolved by the guard chain, after the controller instance exists, so a
     * decorated property would keep its initial value. Parameter only, by design.
     */
    class Holder {
      who: any;
    }
    (CurrentIdentity() as any)(Holder.prototype, "who", undefined);
    const asProperty = getAllMetadataForTarget(Holder).find(item => item.type === "property");
    expect(asProperty).toBeUndefined();
  });
});
