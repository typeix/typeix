<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# @typeix/resty-security

[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

Identity and access control for the [resty](../resty) framework: a declarative rule list, credential
resolution, a per-request identity and method level checks.

The vocabulary is deliberately its own — `Identity`, `Grant`, `GuardChain`, `@Guard` — so nothing here has to be
mapped mentally onto another framework's names.

## Requirements

- Node.js `^26.0.0`
- `@typeix/resty` `^9.1.0`

No new runtime dependency: password hashing uses `node:crypto` `scrypt`.

## Installing

```bash
npm i @typeix/resty-security
```

## Quick start

```ts
import {createServer} from "http";
import {Controller, GET, PathParam, pipeServer, RootModule} from "@typeix/resty";
import {
  CurrentIdentity, DefaultAuthenticator, Identity, IdentityStore,
  LoginChecker, ScryptPasswordHasher, SecurityConfiguration, identityOf
} from "@typeix/resty-security";

class UsersStore implements IdentityStore {
  async find(name: string): Promise<Identity | null> {
    return name === "ada" ? identityOf({name, grants: ["ROLE_EDITOR", "article:write"]}) : null;
  }

  async passwordOf(name: string): Promise<string | null> {
    return name === "ada" ? process.env.ADA_HASH : null;   // scrypt hash, see PasswordHasher
  }
}

@Controller({path: "/articles"})
class ArticlesController {
  @GET("/me")
  me(@CurrentIdentity() who: Identity) {
    return {name: who.name};
  }

  @GET("/<id>")
  read(@PathParam("id") id: string) {
    return {id};
  }
}

@SecurityConfiguration({
  authenticator: new DefaultAuthenticator(new LoginChecker(new UsersStore(), new ScryptPasswordHasher())),
  guards: guards => guards
    .match("/health", "open()")
    .match("/docs/**", "inGrant('DEVELOPER')")
    .match("/articles", "may('article:write')", ["POST"])
    .match("/articles/<id>", "#id == 'public' or inGrant('EDITOR')")
    .anyRequest("identified()")
})
@RootModule({shared_providers: [], controllers: [ArticlesController]})
class Application {}

const server = createServer();
await pipeServer(server, Application);   // no options: the chain comes from the decorator
server.listen(3000);
```

`pipeSwagger(server, Application)` and `pipeGraphQL(server, Application)` then sit behind the same chain, because their
routes are registered through the same pipeline.

## Examples

Every example below compiles against the public API. Pick the one closest to what you are building.

- [Public API, nothing protected](#public-api-nothing-protected)
- [Bearer token](#bearer-token)
- [Login with a password](#login-with-a-password)
- [Static API key](#static-api-key)
- [Roles](#roles)
- [Permissions](#permissions)
- [Tenant and attribute rules](#tenant-and-attribute-rules)
- [Versioned API by header](#versioned-api-by-header)
- [Anonymous access with attributes](#anonymous-access-with-attributes)
- [Several credential kinds at once](#several-credential-kinds-at-once)
- [Protecting docs, GraphQL and websockets](#protecting-docs-graphql-and-websockets)
- [Method rules](#method-rules-examples)
- [Reading the identity in a handler](#reading-the-identity-in-a-handler)
- [Custom header, prefix and messages](#custom-header-prefix-and-messages)
- [Registering a chain without the decorator](#registering-a-chain-without-the-decorator)
- [Generating a password hash](#generating-a-password-hash)
- [Pluggable password hasher](#pluggable-password-hasher)
- [Testing a rule without a server](#testing-a-rule-without-a-server)

### Public API, nothing protected

```ts
@SecurityConfiguration({
  guards: guards => guards.anyRequest("open()")
})
@RootModule({shared_providers: [], controllers: [CatalogController]})
class Application {}
```

`open()` allows everyone and, because no `authenticator` is configured, every caller is a guest.

### Bearer token

```ts
import {DefaultAuthenticator, SecurityConfiguration, TokenChecker, identityOf} from "@typeix/resty-security";

const authenticator = new DefaultAuthenticator()
  .add(new TokenChecker(token =>
    token === process.env.STATIC_TOKEN
      ? identityOf({name: "service", grants: ["ROLE_SERVICE", "catalog:read"]})
      : null
  ));

@SecurityConfiguration({
  authenticator,
  guards: guards => guards
    .match("/health", "open()")
    .anyRequest("identified()")
})
@RootModule({shared_providers: [], controllers: [CatalogController]})
class Application {}
```

The verifier is a plain function, so a real JWT library plugs in without this package depending on one:

```ts
const authenticator = new DefaultAuthenticator()
  .add(new TokenChecker(async token => {
    const payload = await jose.jwtVerify(token, secret);      // your library, your policy
    return identityOf({name: payload.sub, grants: payload.grants});
  }));
```

### Login with a password

```ts
import {
  DefaultAuthenticator, Identity, IdentityStore, LoginChecker,
  ScryptPasswordHasher, SecurityConfiguration, identityOf
} from "@typeix/resty-security";

class UsersStore implements IdentityStore {
  async find(name: string): Promise<Identity | null> {
    const user = await db.users.byName(name);
    return user === null ? null : identityOf({
      name: user.name,
      grants: user.roles,                    // already including ROLE_
      attributes: {tenant: user.tenant}
    });
  }

  async passwordOf(name: string): Promise<string | null> {
    return await db.users.passwordHash(name);
  }
}

@SecurityConfiguration({
  authenticator: new DefaultAuthenticator([new LoginChecker(new UsersStore(), new ScryptPasswordHasher())]),
  guards: guards => guards.anyRequest("identified()")
})
@RootModule({shared_providers: [], controllers: [AccountController]})
class Application {}
```

A caller sends `Authorization: Basic base64(name:password)`, and the identity is then available to
`identified()` and to every rule.

### Static API key

No authenticator needed — the rule reads the header directly:

```ts
@SecurityConfiguration({
  guards: guards => guards
    .match("/api/**", "header('x-api-key') == 'secret-key'")
    .anyRequest("closed()")
})
@RootModule({shared_providers: [], controllers: [ApiController]})
class Application {}
```

`closed()` on the fallback means anything not matched is denied, including a path somebody adds later.

### Roles

```ts
@SecurityConfiguration({
  authenticator,
  guards: guards => guards
    .match("/admin/**", "inGrant('ADMIN')")
    .match("/reports/**", "inAnyGrant('ADMIN','AUDITOR')")
    .anyRequest("identified()")
})
```

`inGrant("ADMIN")` checks `ROLE_ADMIN`, so a store returning `["ROLE_ADMIN"]` is enough.

### Permissions

```ts
@SecurityConfiguration({
  authenticator,
  guards: guards => guards
    .match("/articles", "may('article:write')", ["POST"])
    .match("/articles/<id>", "may('article:delete')", ["DELETE"])
    .match("/articles/**", "mayAny('article:read','article:write')")
    .anyRequest("identified()")
})
```

The third argument restricts a rule to http methods, so `GET /articles` and `POST /articles` can have different rules.

### Tenant and attribute rules

```ts
@SecurityConfiguration({
  authenticator,
  guards: guards => guards
    .match("/internal/**", "identity.tenant == 'acme'")
    .match("/org/<org>/**", "#org == identity.org")
    .anyRequest("identified()")
})
```

Any identity attribute is readable as `identity.<name>`, and any route parameter as `#name`.

### Versioned API by header

```ts
@SecurityConfiguration({
  authenticator,
  guards: guards => guards
    .match("/v2/**", "header('x-api-version') == '2'")
    .match("/search", "query('admin') == 'true' and inGrant('ADMIN')")
    .match("/export", "method == 'POST' or inGrant('ADMIN')")
    .anyRequest("identified()")
})
```

`header()` is case insensitive, `query()` reads the query string, and `method` is the http method.

### Anonymous access with attributes

`guestFactory` attaches request information to the guest identity, so an open route can still match on it:

```ts
@SecurityConfiguration({
  guestFactory: () => guestIdentity({tenant: "public", channel: "web"}),
  guards: guards => guards
    .match("/public/**", "guest() and identity.tenant == 'public'")
    .anyRequest("identified()")
})
```

### Several credential kinds at once

Checkers are tried in order and the first one that answers non-null wins:

```ts
const authenticator = new DefaultAuthenticator()
  .add(new LoginChecker(new UsersStore(), new ScryptPasswordHasher()))     // Basic login
  .add(new TokenChecker(token => resolveApiToken(token)))                  // Bearer token
  .add(new TokenChecker(token => resolveServiceToken(token)));             // second bearer source
```

### Protecting docs, GraphQL and websockets

`/docs` and `/graphql` are registered through the same pipeline as application routes, so one chain covers them:

```ts
import {createServer} from "http";
import {pipeServer} from "@typeix/resty";
import {pipeSwagger} from "@typeix/resty-swagger";
import {pipeGraphQL} from "@typeix/resty-graphql";

@SecurityConfiguration({
  authenticator,
  guards: guards => guards
    .match("/health", "open()")
    .match("/docs/**", "inGrant('DEVELOPER')")
    .match("/graphql", "identified()")
    .anyRequest("identified()")
})
@RootModule({shared_providers: [], controllers: [ArticleController, BooksResolver]})
class Application {}

const server = createServer();
await pipeServer(server, Application);
await pipeSwagger(server, Application, {path: "/docs"});     // now behind the chain
await pipeGraphQL(server, Application, {path: "/graphql"});  // and so is this
server.listen(3000);
```

Without this, the documentation of a protected API would be readable by anyone.

For Socket.IO, authentication happens at the handshake, in a connection middleware. That middleware is constructed by
the socket injector, so `Socket` and `IncomingMessage` are injectable:

```ts
import {Middleware, Socket} from "@typeix/resty-socket-io";
import {DefaultAuthenticator, GuardChain, IDENTITY, Identity, buildGuards} from "@typeix/resty-security";

class HandshakeMiddleware implements Middleware {
  @Inject() private socket!: Socket;
  @Inject() private request!: IncomingMessage;
  @Inject() private chain!: GuardChain;                  // or your own authenticator

  async use(_socket: Socket, next: (error?: Error) => void) {
    const header = this.request.headers.authorization;
    const identity: Identity = await resolveHandshake(header);   // your credential logic
    if (identity === null) {
      return next(new Error("Unauthorized"));
    }
    /** per connection, not per request: the injector lives as long as the socket */
    this.socket.data.identity = identity;
    next();
  }
}

@SocketIOController({middlewares: [HandshakeMiddleware]})
class ChatController {
  @Subscribe("message")
  @Guard("may('chat:write')")
  onMessage(@Args() payload: unknown[]) { … }
}
```

The handshake decides who the connection belongs to; `@Guard` on an event reuses the identity established there. Note
that `@typeix/resty-ws` has no `middlewares` option, so a raw websocket controller cannot authenticate at connect time.

### Method rules examples

```ts
@Controller({path: "/articles"})
class ArticlesController {

  /** route rule already allowed any identified caller, this narrows it further */
  @GET("/<id>")
  @Guard("inGrant('EDITOR') or #id == identity.name")
  read(@PathParam("id") id: string) { … }

  @POST()
  @Guard("may('article:write')")
  create(body: CreateArticle) { … }

  /** the result exists only after the handler ran, so this is the only place to inspect it */
  @DELETE("/<id>")
  @Guard("may('article:delete')")
  @GuardResult("result.owner == identity.name")
  remove(@PathParam("id") id: string) { … }

  /** open even though the route rule denies it, useful for a public feed */
  @GET("/feed")
  @Open()
  feed() { … }
}
```

### Reading the identity in a handler

```ts
@Controller({path: "/me"})
class MeController {

  @GET()
  read(@CurrentIdentity() who: Identity) {
    return {name: who.name, grants: who.grants, tenant: who.attributes?.tenant};
  }
}
```

A service can read the identity too, but it has to be **request scoped** — declared in
`@Controller({providers: [...]})`, so resty constructs it from the per-request injector:

```ts
@Injectable()
class AuditService {
  @Inject() private injector!: Injector;

  record(event: string) {
    const who = this.injector.has(IDENTITY) ? this.injector.get(IDENTITY) as Identity : guestIdentity();
    return audit.write({event, actor: who.name});
  }
}

@Controller({path: "/articles", providers: [AuditService]})
class ArticlesController {
  @Inject() private audit!: AuditService;

  @POST()
  create(body: CreateArticle) {
    this.audit.record("article.created");
    return body;
  }
}
```

A service in a module `providers` array is a singleton built from the module injector, which never holds a request
identity — there it would always read the guest.

### Custom header, prefix and messages

```ts
@SecurityConfiguration({
  authenticator,
  tokenHeader: "x-auth",              // default: authorization
  tokenPrefix: "Token",               // default: "Bearer "
  challengeMessage: "Login required", // 401 body
  denialMessage: "Not enough grants", // 403 body
  guards: guards => guards.anyRequest("identified()")
})
```

### Registering a chain without the decorator

`@SecurityConfiguration` publishes the chain through metadata, but `ServerConfig.interceptors` is public if you prefer to
wire it yourself:

```ts
import {GuardChain, buildGuards} from "@typeix/resty-security";

const chain = new GuardChain({
  guards: buildGuards(guards => guards.anyRequest("identified()")),
  authenticator,
  challengeMessage: "Unauthorized",
  denialMessage: "Forbidden"
});

/**
 * A value provider, not the instance itself: `interceptors` takes a class or an `IProvider`, and
 * the chain carries its parsed rules, so it is handed over as a value.
 */
await pipeServer(server, Application, {interceptors: [{provide: GuardChain, useValue: chain}]});
```

`@SecurityConfiguration` does exactly this internally, so the two forms behave identically.

### Generating a password hash

```ts
import {ScryptPasswordHasher} from "@typeix/resty-security";

const hasher = new ScryptPasswordHasher();          // cost 16384 by default
console.log(await hasher.hash("correct horse"));    // scrypt$16384$8$1$<salt>$<key>
```

Store the whole string. The cost parameters travel inside it, so raising them later does not invalidate stored hashes.
A one-liner for a shell:

```bash
node -e "const {ScryptPasswordHasher}=require('@typeix/resty-security');new ScryptPasswordHasher().hash(process.argv[1]).then(console.log)" "my password"
```

### Pluggable password hasher

```ts
const argon: PasswordHasher = {
  hash: password => argon2.hash(password),
  verify: (password, stored) => argon2.verify(stored, password)
};

new LoginChecker(new UsersStore(), argon);
```

### Testing a rule without a server

`buildGuards` is pure, so a rule list can be asserted directly:

```ts
import {buildGuards, identityOf} from "@typeix/resty-security";

const guards = buildGuards(g => g
  .match("/articles", "may('article:write')", ["POST"])
  .anyRequest("identified()"));

const editor = identityOf({name: "ada", grants: ["article:write"]});

expect(guards.allows({path: "/articles", method: "POST"}, editor).allowed).toBe(true);
expect(guards.allows({path: "/articles", method: "POST"}, guestIdentity()).allowed).toBe(false);
```

The same works for a single expression:

```ts
import {evaluateExpression, parseExpression} from "@typeix/resty-security";

const ast = parseExpression("inGrant('EDITOR') and header('x-tenant') == identity.tenant");
expect(evaluateExpression(ast, {identity: editor, headers: {"x-tenant": "acme"}})).toBe(true);
```

## The rule list

Rules are evaluated in declaration order and **the first match wins**. A request that matches nothing is **denied** —
that default is the point: an endpoint added later without a rule is protected, not open.

```ts
guards: guards => guards
  .match("/admin/public", "open()")                            // specific first
  .match("/admin/**", "inGrant('ADMIN')")
  .match("/articles", "may('article:write')", ["POST"])
  .anyRequest("identified()")                                  // must be last
```

Each expression is parsed **once**, right here, and the resulting tree is stored on the rule. A request only walks that
tree, so no parsing ever happens while serving traffic, and an invalid rule fails at boot instead of at the first
request.

`anyRequest()` is optional. Declaring a rule after it throws at boot, because such a rule could never match.

### What a rule can read

| Property or method | Reads |
|---|---|
| `identity` | the `Identity`, including `name` and `attributes` |
| `identified` / `guest` | booleans for the authentication state |
| `params` | route parameters captured by the path template |
| `path` / `method` | the resolved request path and http method |
| `header(name)` | a request header, matched case insensitively |
| `query(name)` | a query string value |
| `attribute(name)` | an identity attribute, same as `identity.attributes[name]` |
| `result` | the handler return value, `@GuardResult` only |
| `inGrant(role)` / `inAnyGrant(...roles)` | role membership, `ROLE_` prefixed |
| `may(permission)` / `mayAny(...permissions)` | permission membership |

The chain receives these from the resolved route, so they are the same values the handler sees.

```ts
guards: guards => guards
  .match("/v2/**", "header('x-api-version') == '2'")
  .match("/search", "query('admin') == 'true' and inGrant('ADMIN')")
  .match("/articles", "method != 'POST' or may('article:write')")
  .anyRequest("identified()")
```

`header()` and `query()` return a value, so they are only meaningful inside a comparison; using one on its own is a
parse error. A repeated header resolves to its first value. There is no `implies` operator: write
`method != 'POST' or may('article:write')`.

### Patterns

| Pattern | Matches |
|---|---|
| `/health` | exactly `/health` |
| `/docs/**` | `/docs`, `/docs/a`, `/docs/a/b` and `/docs/` — the slash is part of `/**` |
| `/users/<id>` | one segment, same as `/users/*` |
| `/users/<id:(\\d+)>` | one segment that also matches the inline pattern, so `/users/abc` is **not** matched |
| `/v<version:(\\d+)>/users/<id>` | an inline pattern inside a segment, `/v2/users/7` |
| `/files/<path:([\\s\\S]+)>` | an inline pattern that crosses segments, `/files/a/b/c.txt` |
| `/openapi.json` | exactly, a dot is not a wildcard |

A trailing slash is ignored. A matcher may be restricted to methods with the third argument.

**Inline patterns are honoured exactly like the router.** `/users/<id:(\\d+)>` protects the same requests the
router serves, so a rule cannot silently cover `/users/abc` while the endpoint rejects it.

```ts
guards: guards => guards
  .match("/users/<id:(\\d+)>", "inGrant('SUPPORT')")     // numeric ids only
  .match("/files/<path:([\\s\\S]+)>", "may('file:read')")
  .match("/v<version:(\\d+)>/reports/**", "inGrant('ANALYST')")
```

Patterns the router cannot express, `/docs/**` and `/**`, are guard-only: `RouteParser` rejects them with
"Nothing to repeat", so they exist for rules and are matched by this package alone.

### One intentional difference from the router

The router compiles a bare `<param>` to `([\\s\\S]+)`, which can swallow `/`: `/a/<x>/b/<y>` matches `/a/1/x/b/2`.
The guard matcher keeps a bare parameter inside one segment, because a security pattern has to be predictable —
`/users/<id>` must not also cover `/users/1/2/3/delete`. Anything that genuinely needs to cross segments uses an
explicit inline pattern, which both sides handle identically.

### Rule order decides overlapping patterns

First match wins, so a broad pattern declared before a specific one also covers the specific path:

```ts
.match("/files/<path:([\\s\\S]+)>", "open()")        // declared first, wins for /files/private too
.match("/files/private/**", "inGrant('ADMIN')")

.match("/files/private/**", "inGrant('ADMIN')")          // declared first, protects it
.match("/files/<path:([\\s\\S]+)>", "open()")
```

Put the most specific patterns first.

### Grammar

A closed grammar, parsed once at boot. An unknown function is a startup error, never a silent allow.

| Expression | True when |
|---|---|
| `open()` / `closed()` | always / never |
| `identified()` | the caller is authenticated |
| `guest()` | the caller is anonymous |
| `inGrant('EDITOR')` | the identity holds `ROLE_EDITOR` |
| `inAnyGrant('A','B')` | any of them |
| `may('article:write')` | the identity holds that permission |
| `mayAny('a','b')` | any of them |
| `and`, `or`, `not`, `!`, `( )` | boolean composition |
| `identity.name == 'ada'` | comparison against the identity |
| `identity.tenant == 'acme'` | attribute shorthand |
| `#id == identity.name` | comparison against a route param |
| `header('x-api-version') == '2'` | request header, case insensitive |
| `query('page') == '2'` | query string value |
| `path == '/articles/1'` | the request path |
| `method == 'POST'` | the request method |
| `result.owner == identity.name` | `@GuardResult` only |

Role names get a prefix, `ROLE_` by default, so `inGrant('EDITOR')` checks `ROLE_EDITOR`. Permissions are matched as
written.

## Credentials

`DefaultAuthenticator` holds the checkers. The first one that supports the credential kind and answers non-null wins.

```ts
const authenticator = new DefaultAuthenticator()
  .add(new LoginChecker(usersStore, hasher))               // kind "login", from Basic or a login form
  .add(new TokenChecker(token => verifyJwt(token)));       // kind "token", from Bearer
```

| Option | Default | Description |
|---|---|---|
| `tokenHeader` | `authorization` | header carrying a bearer token |
| `tokenPrefix` | `Bearer ` | prefix inside that header |
| `challengeMessage` | `Unauthorized` | body message for 401 |
| `denialMessage` | `Forbidden` | body message for 403 |
| `guestFactory` | – | build the guest identity, e.g. to attach request attributes |

`TokenChecker` takes a verifier function, so any token format works — including a JWT verified by a library of your
choice. This package does not depend on one.

### Password hashing

```ts
const hasher = new ScryptPasswordHasher();     // cost 16384 by default
const stored = await hasher.hash("secret");    // scrypt$16384$8$1$<salt>$<key>
await hasher.verify("secret", stored);         // timingSafeEqual
```

The cost parameters travel inside the hash, so raising them later does not invalidate stored hashes. A malformed hash
is a rejected verification, not an exception. `PasswordHasher` is an interface: bcrypt or argon2 can replace it without
touching this package.

## Method rules

```ts
@Controller({path: "/articles"})
class ArticlesController {

  @GET("/<id>")
  @Guard("inGrant('EDITOR') or #id == identity.name")
  read(@PathParam("id") id: string) { … }

  @POST()
  @Guard("may('article:write')")
  @GuardResult("result.owner == identity.name")
  create(body: CreateArticle) { … }

  @GET("/feed")
  @Open()
  feed() { … }
}
```

`@Guard` and `@GuardResult` are `@typeix/di` method interceptors, so they also work on a graphql resolver method. They
run **after** the route level chain. `@Open()` allows the method even when the route rule denies it.

`@CurrentIdentity()` injects the identity into a handler **parameter**. It is parameter-only by design — see
[limitations](#limitations).

## The identity

```ts
interface Identity {
  name: string;                                 // compared by rules
  grants: string[];                              // includes the role prefix
  attributes?: Record<string, any>;              // readable as identity.<key>
  authenticated: boolean;
  issuedAt?: number;
  expiresAt?: number;
}
```

The identity is resolved once per request and stored on the request injector, together with an `IdentityContext`
(`IDENTITY_CONTEXT`) that an authenticator can write into. Nothing is stored in a module level variable, so two
concurrent requests can never see each other's identity.

## How it attaches to the application

`pipeServer(server, Application)` takes no configuration. `@SecurityConfiguration` publishes the chain through
metadata that `pipeServer` reads, so one chain covers every route:

```
@SecurityConfiguration  →  APPLICATION_INTERCEPTORS metadata
                        →  ServerConfig.interceptors
                        →  every createRouteHandler route, including /docs and /graphql
```

The same mechanism lets you register a chain explicitly if you prefer:

```ts
await pipeServer(server, Application, {interceptors: [new GuardChain(options)]});
```

## Diagnostics and failure modes

- **An invalid rule fails at boot.** `Guard("hasRole('ADMIN')")` throws `unknown rule function "hasRole"` when the
  class is defined, not when a request arrives. The same applies to a malformed expression or an empty rule.
- **A denial is a returned body, not a thrown error.** The chain sets the status and returns
  `{message, statusCode}`. A thrown `RouterError` would be re-dispatched to the error route, and without an `@OnError`
  handler that lookup throws its own 404 and overwrites the status.
- **A request that matches no rule is denied.**

## Performance

Measured with `npm run bench` on Node 26. Every case is warmed up and the median of several samples is reported, so the
numbers are stable enough to compare against.

**Parsing is a boot cost only.** Each expression is parsed once, when the class or the builder is defined, and the AST
is stored on the rule. A request only walks that tree:

| | median |
|---|---|
| parse `inGrant('EDITOR')` | 0.19 µs |
| parse `identified() and inGrant('EDITOR') and header('x-api-version') == '2' and query('page') == '2'` | 1.09 µs |
| eval `identified()` | 0.009 µs |
| eval the same four-clause rule | 0.097 µs |

The heaviest expression costs ~11x more to parse than to evaluate, and it is parsed once for the whole process.

**A full guard chain decision** — credential resolution, rule lookup, rule evaluation:

| | median |
|---|---|
| no token, open route | 0.33 µs |
| no token, denied (401 path) | 0.36 µs |
| bearer token, allowed | 0.58 µs |

For context, an empty resty HTTP request measured ~46 µs, so the chain is roughly 1% of a request.

**Rule lookup is linear**, because first match wins and the list must be scanned in order:

| rules | unmatched path (worst case) | per rule |
|---|---|---|
| 5 | 0.10 µs | 0.021 µs |
| 25 | 0.56 µs | 0.023 µs |
| 100 | 2.39 µs | 0.024 µs |
| 400 | 14.76 µs | 0.037 µs |

Performance is guarded in two layers:

| Layer | Purpose | How |
|---|---|---|
| `npm run bench` | exact medians, human readable | runs `bench/`, exits non-zero when a budget is exceeded |
| `src/benchmark-spec.ts` | regression guard inside the normal suite | 12 spec cases with generous budgets |

The spec runs on every `npm test`, so an accidental parse-inside-a-request or a quadratic lookup fails CI. Its budgets
are 10-50x the measured median on purpose: the suite runs 15 packages in parallel, so a tight threshold would flake.
For tight budgets on a quiet machine:

```bash
BENCH_STRICT=1 npm test
```

The spec also asserts the *relationships*, not just the absolute numbers: parsing costs more than evaluating (which is
why the AST is cached), and 16x the rules stays well under quadratic.

## Limitations

- **Route rules match on the path and method only.** There is no per-tenant or per-header rule at the route level; use
  a `guestFactory` attribute plus an expression, or a `@Guard` on the method.
- **Rule lookup is a linear scan.** With first match wins, an unmatched path pays for every rule before the fallback:
  about 0.024 µs per rule, so 400 rules cost ~15 µs. Put the rules that match most traffic first, and prefer a small
  rule list over one entry per route.
- **`@Guard` cannot read the handler result.** It runs before the handler, so `result` is undefined and a rule that
  references it never matches. Use `@GuardResult` for anything that inspects the return value.
- **Declare specific routes before parameterised ones.** Resty matches by registration order, so `@GET("/open")` must
  come before `@GET("/<id>")` or the second one wins for both.
- **Sessions are not implemented.** Credentials are re-resolved on every request; a session store would be an
  application concern on top of `IdentityStore`.
- **No CSRF protection yet.** Stateless bearer tokens do not need it; a cookie based setup does.
- **`@Guard` runs after the route chain**, so an anonymous caller never reaches a method rule on a protected route.
- **`@CurrentIdentity()` is parameter-only.** The identity is resolved by the chain, which runs *after* the controller
  instance is constructed, so a decorated property would keep its initial value. Inject a parameter, or use a request
  scoped service as shown in [examples](#reading-the-identity-in-a-handler).
- **A denial from `@Guard` is rendered by the chain, not by the router.** The chain translates the `RouterError` into
  the response. Without `@SecurityConfiguration` in front of it, a method denial reaches the router's error route and
  needs an `@OnError` handler to render a 403 instead of a 404.
- **No refresh tokens or revocation list.** `expiresAt` is checked by `isIdentityValid`, the rest is yours.
- **Websocket handshakes are not covered.** `@typeix/resty-ws` has no middleware hook; `@typeix/resty-socket-io` can
  use its own `middlewares` option.

## License

MIT

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty-security
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
