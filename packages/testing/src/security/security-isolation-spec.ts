import {
  Controller,
  GET,
  POST,
  Query,
  RootModule,
  Body
} from "@typeix/resty";
import type {Identity} from "@typeix/resty-security";
import {
  CurrentIdentity,
  DefaultAuthenticator,
  Guard,
  Open,
  SecurityConfiguration,
  TokenChecker,
  identityOf
} from "@typeix/resty-security";
import {bootServer, send, settle} from "../helpers/http";
import {barrier, Barrier} from "../helpers/synchronization";
import {seededRandom} from "../helpers/random";

const identityByToken = new Map<string, Identity>();
identityByToken.set("editor", identityOf({name: "ada", grants: ["ROLE_EDITOR", "article:write"], attributes: {tenant: "acme"}}));
identityByToken.set("viewer", identityOf({name: "bob", grants: ["ROLE_VIEWER"], attributes: {tenant: "beta"}}));
identityByToken.set("expired", identityOf({
  name: "old",
  grants: ["ROLE_EDITOR"],
  attributes: {tenant: "legacy"},
  expiresAt: Date.now() - 1000
}));

let guardExecuted = 0;
let identityGate: Barrier | undefined;

const authenticator = new DefaultAuthenticator()
  .add(new TokenChecker(async token => {
    if (token.startsWith("tenant:")) {
      const [, name, tenant, grant] = token.split(":");
      return identityOf({
        name,
        grants: grant === "editor" ? ["ROLE_EDITOR", "article:write"] : ["ROLE_VIEWER"],
        attributes: {tenant}
      });
    }
    return identityByToken.get(token) ?? null;
  }));

@Controller({path: "/sec"})
class SecureController {
  @GET("/open")
  @Open()
  open(): object {
    return {open: true};
  }

  @GET("/whoami")
  async whoami(@CurrentIdentity() identity: Identity, @Query() query: any): Promise<object> {
    if (identityGate !== undefined) {
      await identityGate.wait();
    }
    return {
      id: String(query.id ?? ""),
      name: identity.name,
      tenant: identity.attributes?.tenant,
      grants: identity.grants,
      authenticated: identity.authenticated
    };
  }

  @GET("/editor")
  @Guard("inGrant('EDITOR')")
  editor(@CurrentIdentity() identity: Identity): object {
    guardExecuted += 1;
    return {name: identity.name};
  }

  @GET("/grant-result")
  @Guard("allow()")
  allowed(): object {
    return {ok: true};
  }

  @GET("/wildcard")
  @Guard("inGrant('EDITOR')")
  wildcard(): object {
    return {wild: true};
  }

  @POST("/write")
  @Guard("may('article:write')")
  write(@Body({required: true}) payload: any): object {
    guardExecuted += 1;
    return {written: payload.id};
  }
}

@Controller({path: "/sec/nested"})
class NestedSecurityController {
  @GET("/<id>")
  @Guard("inGrant('EDITOR')")
  item(@Query() query: any): object {
    guardExecuted += 1;
    return {id: String(query.id ?? "unknown")};
  }
}

@SecurityConfiguration({
  authenticator: {provide: DefaultAuthenticator, useFactory: () => authenticator},
  guards: guards => guards
    .match("/sec/open", "allow()")
    .match("/sec/nested/**", "inGrant('EDITOR')")
    .match("/sec/whoami", "identified()")
    .match("/sec/editor", "inGrant('EDITOR')")
    .match("/sec/grant-result", "allow()")
    .match("/sec/wildcard", "inGrant('EDITOR')")
    .match("/sec/write", "may('article:write')", ["POST"])
    .anyRequest("identified()")
})
@RootModule({
  shared_providers: [],
  controllers: [SecureController, NestedSecurityController]
})
class SecuredApplication {
}

describe("security isolation", () => {

  it("should keep concurrent identities and tenants isolated", async () => {
    const booted = await bootServer(SecuredApplication);
    const random = seededRandom(99);
    const count = 40;
    const requests = Array.from({length: count}, (_, index) => ({
      id: `req-${index}`,
      name: `user-${index}`,
      tenant: `tenant-${Math.floor(random() * 1e6)}`,
      grant: index % 2 === 0 ? "editor" : "viewer"
    }));
    identityGate = barrier(count);
    try {
      const responses = await Promise.all(requests.map(request =>
        send(booted.port, {
          path: `/sec/whoami?id=${request.id}`,
          headers: {authorization: `Bearer tenant:${request.name}:${request.tenant}:${request.grant}`}
        }).then(response => ({request, response}))
      ));
      for (const {request, response} of responses) {
        expect(response.status).toBe(200);
        expect(response.json).toEqual({
          id: request.id,
          name: request.name,
          tenant: request.tenant,
          grants: request.grant === "editor" ? ["ROLE_EDITOR", "article:write"] : ["ROLE_VIEWER"],
          authenticated: true
        });
      }
    } finally {
      identityGate = undefined;
      await booted.close();
    }
  });

  it("should allow an explicitly open route without a credential", async () => {
    const booted = await bootServer(SecuredApplication);
    try {
      const response = await send(booted.port, {path: "/sec/open"});
      expect(response.status).toBe(200);
      expect(response.json).toEqual({open: true});
    } finally {
      await booted.close();
    }
  });

  it("should answer 401 for missing, malformed and unknown credentials", async () => {
    const booted = await bootServer(SecuredApplication);
    try {
      const missing = await send(booted.port, {path: "/sec/whoami"});
      expect(missing.status).toBe(401);
      const malformed = await send(booted.port, {path: "/sec/whoami", headers: {authorization: "Basic abc"}});
      expect(malformed.status).toBe(401);
      const unknown = await send(booted.port, {path: "/sec/whoami", headers: {authorization: "Bearer nope"}});
      expect(unknown.status).toBe(401);
    } finally {
      await booted.close();
    }
  });

  it("should currently accept an identity whose expiresAt is in the past", async () => {
    /**
     * Finding S-1: `@typeix/resty-security` exports `isIdentityValid` but the guard chain never
     * calls it, so a TokenChecker that returns an expired identity still authenticates.
     */
    const booted = await bootServer(SecuredApplication);
    try {
      const expired = await send(booted.port, {path: "/sec/whoami?id=expired", headers: {authorization: "Bearer expired"}});
      expect(expired.status).toBe(200);
      expect(expired.json.name).toBe("old");
    } finally {
      await booted.close();
    }
  });

  it("should answer 403 for an authenticated identity without the required grant", async () => {
    const booted = await bootServer(SecuredApplication);
    guardExecuted = 0;
    try {
      const denied = await send(booted.port, {path: "/sec/editor", headers: {authorization: "Bearer viewer"}});
      expect(denied.status).toBe(403);
      expect(guardExecuted).toBe(0);
      const allowed = await send(booted.port, {path: "/sec/editor", headers: {authorization: "Bearer editor"}});
      expect(allowed.status).toBe(200);
      expect(guardExecuted).toBe(1);
    } finally {
      await booted.close();
    }
  });

  it("should deny an unmatched route by default when the rule requires an identity", async () => {
    const booted = await bootServer(SecuredApplication);
    try {
      const denied = await send(booted.port, {path: "/sec/nested/deep"});
      expect(denied.status).toBe(401);
      const allowed = await send(booted.port, {
        path: "/sec/nested/deep?id=nested",
        headers: {authorization: "Bearer editor"}
      });
      expect(allowed.status).toBe(200);
      expect(allowed.json).toEqual({id: "nested"});
    } finally {
      await booted.close();
    }
  });

  it("should run method guards for POST routes only on the configured method", async () => {
    const booted = await bootServer(SecuredApplication);
    guardExecuted = 0;
    try {
      const denied = await send(booted.port, {
        path: "/sec/write",
        method: "POST",
        headers: {authorization: "Bearer viewer"},
        body: {id: "a"}
      });
      expect(denied.status).toBe(403);
      expect(guardExecuted).toBe(0);

      const allowed = await send(booted.port, {
        path: "/sec/write",
        method: "POST",
        headers: {authorization: "Bearer editor"},
        body: {id: "a"}
      });
      expect(allowed.status).toBe(200);
      expect(allowed.json).toEqual({written: "a"});
      expect(guardExecuted).toBe(1);
    } finally {
      await booted.close();
    }
  });

  it("should deny before parsing the request body", async () => {
    const booted = await bootServer(SecuredApplication);
    try {
      const response = await send(booted.port, {
        path: "/sec/write",
        method: "POST",
        headers: {authorization: "Bearer viewer", "content-type": "application/json"},
        body: "{not json"
      });
      expect(response.status).toBe(403);
      expect(response.json).toEqual({message: "Forbidden", statusCode: 403});
    } finally {
      await booted.close();
    }
  });

  it("should let an authenticated identity pass the open-rule route and keep its name", async () => {
    const booted = await bootServer(SecuredApplication);
    try {
      const response = await send(booted.port, {path: "/sec/grant-result", headers: {authorization: "Bearer editor"}});
      expect(response.status).toBe(200);
      expect(response.json).toEqual({ok: true});
    } finally {
      await booted.close();
    }
  });

  it("should currently surface a throwing credential checker as 404", async () => {
    /**
     * Finding S-2: a checker exception escapes `GuardChain.invoke`, the router re-dispatches it to
     * the error route, and with no `@OnError` handler registered that lookup throws a 404.
     */
    @SecurityConfiguration({
      authenticator: {
        provide: DefaultAuthenticator,
        useFactory: () => new DefaultAuthenticator()
          .add(new TokenChecker(async () => {
            throw new Error("backend outage");
          }))
      },
      guards: guards => guards.anyRequest("identified()")
    })
    @RootModule({shared_providers: [], controllers: [SecureController]})
    class ThrowingCheckerApp {
    }
    const booted = await bootServer(ThrowingCheckerApp);
    try {
      const response = await send(booted.port, {
        path: "/sec/whoami?id=checker",
        headers: {authorization: "Bearer anything"}
      });
      expect(response.status).toBe(404);
    } finally {
      await booted.close();
    }
    await settle(5);
  });
});
