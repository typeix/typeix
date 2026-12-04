import {Inject, Injectable} from "@typeix/di";
import {getAllMetadataForTarget, TS_PARAMS} from "@typeix/metadata";
import {Args, Context, Info, Parent, Field, InputType, Resolver, Query} from "../decorators";
import {TypeRegistry} from "../schema/type-registry";
import {buildArgumentPlan, bindArguments} from "./argument-binder";

class UserService {
  find(id: string): string {
    return `user-${id}`;
  }
}

@InputType()
class UsersFilter {
  @Field({nullable: true})
  name: string;

  @Field({nullable: true})
  role: string;
}

@Injectable()
@Resolver()
class UsersResolver {

  @Query(() => String)
  withNamedArg(@Args("id") id: string): string {
    return id;
  }

  @Query(() => String)
  withTypedArg(@Args("id", () => String) id: string): string {
    return id;
  }

  @Query(() => String)
  withInput(@Args() filter: UsersFilter): string {
    return filter.name;
  }

  @Query(() => String)
  withEverything(
    @Parent() parent: any,
    @Context() context: any,
    @Info() info: any
  ): string {
    return `${parent}|${context}|${info}`;
  }

  @Query(() => String)
  withInjection(
    @Args("id") id: string,
    @Inject(UserService) service: UserService,
    inferred: UserService
  ): string {
    return `${id}|${service.find(id)}|${inferred.find(id)}`;
  }

  @Query(() => String)
  withNoDecorators(args: any): string {
    return String(args);
  }

  @Query(() => String)
  withRawArgs(@Args() data: any): string {
    return String(data);
  }
}

function paramTypesOf(Class: Function, propertyKey: string): Array<any> {
  return (getAllMetadataForTarget(Class).find(item =>
    item.propertyKey === propertyKey && item.metadataKey === TS_PARAMS
  )?.args ?? []).slice();
}

describe("argument-binder", () => {

  let registry: TypeRegistry;
  let plan: ReturnType<typeof buildArgumentPlan>;

  beforeEach(() => {
    registry = new TypeRegistry();
  });

  it("should bind a named argument", () => {
    plan = buildArgumentPlan(UsersResolver, "withNamedArg", registry);
    expect(Object.keys(plan.argDefinitions)).toEqual(["id"]);
    expect(String(plan.argDefinitions.id.type)).toBe("String!");
    expect(plan.bindings).toEqual([{kind: "arg", name: "id"}]);
    expect(bindArguments(plan, {args: {id: "7"}, parent: null, context: null, info: null, injector: null}))
      .toEqual(["7"]);
  });

  it("should use an explicit argument type", () => {
    plan = buildArgumentPlan(UsersResolver, "withTypedArg", registry);
    expect(String(plan.argDefinitions.id.type)).toBe("String!");
  });

  it("should flatten an input type into arguments", () => {
    plan = buildArgumentPlan(UsersResolver, "withInput", registry);
    expect(Object.keys(plan.argDefinitions).sort()).toEqual(["name", "role"]);
    expect(plan.bindings).toEqual([{kind: "argsObject", fields: ["name", "role"]}]);
    const bound = bindArguments(plan, {
      args: {name: "Ada", role: "admin", noise: 1},
      parent: null, context: null, info: null, injector: null
    });
    expect(bound).toEqual([{name: "Ada", role: "admin"}]);
  });

  it("should bind parent, context and info", () => {
    plan = buildArgumentPlan(UsersResolver, "withEverything", registry);
    expect(plan.bindings).toEqual([
      {kind: "parent"},
      {kind: "context"},
      {kind: "info"}
    ]);
    expect(bindArguments(plan, {
      args: {}, parent: "p", context: "c", info: "i", injector: null
    })).toEqual(["p", "c", "i"]);
  });

  it("should resolve injected and inferred dependencies", () => {
    const service = new UserService();
    const injector = {
      get: (token: any) => token === UserService ? service : undefined
    };
    plan = buildArgumentPlan(UsersResolver, "withInjection", registry);
    expect(plan.bindings).toEqual([
      {kind: "arg", name: "id"},
      {kind: "inject", token: UserService},
      {kind: "inject", token: UserService}
    ]);
    expect(bindArguments(plan, {
      args: {id: "3"}, parent: null, context: null, info: null, injector
    })).toEqual(["3", service, service]);
  });

  it("should fail clearly when an injected argument has no injector", () => {
    plan = buildArgumentPlan(UsersResolver, "withInjection", registry);
    expect(() => bindArguments(plan, {
      args: {id: "3"}, parent: null, context: null, info: null, injector: null
    })).toThrow(/context has no "injector"/);
  });

  it("should treat an undecorated parameter as an injection", () => {
    plan = buildArgumentPlan(UsersResolver, "withNoDecorators", registry);
    expect(plan.bindings).toEqual([{kind: "inject", token: Object}]);
    expect(plan.argDefinitions).toEqual({});
  });

  it("should warn when a parameter binds all arguments without an input type", () => {
    const warnings: Array<string> = [];
    const local = new TypeRegistry(message => warnings.push(message));
    plan = buildArgumentPlan(UsersResolver, "withRawArgs", local);
    expect(warnings[0]).toContain("binds all arguments but has no @InputType");
    expect(plan.bindings).toEqual([{kind: "argsRaw"}]);
    const args = {a: 1};
    expect(bindArguments(plan, {
      args, parent: null, context: null, info: null, injector: null
    })).toEqual([args]);
  });

  it("should never mutate reflected parameter metadata", () => {
    const before = JSON.stringify(paramTypesOf(UsersResolver, "withInjection"));
    buildArgumentPlan(UsersResolver, "withInjection", registry);
    bindArguments(buildArgumentPlan(UsersResolver, "withInjection", registry), {
      args: {id: "1"}, parent: null, context: null, info: null,
      injector: {get: () => new UserService()}
    });
    buildArgumentPlan(UsersResolver, "withInput", registry);
    const after = JSON.stringify(paramTypesOf(UsersResolver, "withInjection"));
    expect(after).toBe(before);
  });
});
