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
  authenticator: {
    provide: DefaultAuthenticator,
    useFactory: () => new DefaultAuthenticator([new LoginChecker(new UsersStore(), new ScryptPasswordHasher())])
  },
  guards: guards => guards
    .match("/health", "allow()")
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
- [JWT tokens](#jwt-tokens)
- [Login with a password](#login-with-a-password)
- [Static API key](#static-api-key)
- [Roles](#roles)
- [Permissions](#permissions)
- [Tenant and attribute rules](#tenant-and-attribute-rules)
- [Versioned API by header](#versioned-api-by-header)
- [Anonymous access with attributes](#anonymous-access-with-attributes)
- [Several credential kinds at once](#several-credential-kinds-at-once)
- [An authenticator shared across modules](#an-authenticator-shared-across-modules)
- [Protecting docs, GraphQL and websockets](#protecting-docs-graphql-and-websockets)
- [A custom credential checker](#a-custom-credential-checker)
- [A custom identity store](#a-custom-identity-store)
- [Multi-tenant isolation](#multi-tenant-isolation)
- [Reading the identity outside a handler](#reading-the-identity-outside-a-handler)
- [A custom guard interceptor](#a-custom-guard-interceptor)
- [Identity helpers](#identity-helpers)
- [Testing a secured endpoint](#testing-a-secured-endpoint)
- [Putting it together](#putting-it-together)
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
  guards: guards => guards.anyRequest("allow()")
})
@RootModule({shared_providers: [], controllers: [CatalogController]})
class Application {}
```

`allow()` allows everyone and, because no `authenticator` is configured, every caller is a guest.

### Bearer token

```ts
import {DefaultAuthenticator, SecurityConfiguration, TokenChecker, identityOf} from "@typeix/resty-security";

const authenticator = {
  provide: DefaultAuthenticator,
  useFactory: () => new DefaultAuthenticator()
    .add(new TokenChecker(token =>
      token === process.env.STATIC_TOKEN
        ? identityOf({name: "service", grants: ["ROLE_SERVICE", "catalog:read"]})
        : null
    ))
};

@SecurityConfiguration({
  authenticator,
  guards: guards => guards
    .match("/health", "allow()")
    .anyRequest("identified()")
})
@RootModule({shared_providers: [], controllers: [CatalogController]})
class Application {}
```

For an opaque or custom token the verifier is a plain function. For a JWT, use the built-in adapter —
see [JWT tokens](#jwt-tokens):

```ts
const authenticator = {
  provide: DefaultAuthenticator,
  useFactory: () => new DefaultAuthenticator()
    .add(new JwtTokenChecker(new JwtVerifier({algorithms: ["HS256"], secret: process.env.JWT_SECRET})))
};
```

### JWT tokens

A JWT is a signed credential, so it fits the same `token` kind as any bearer token. The adapter verifies the signature
and the registered claims with `node:crypto`, no dependency, and maps the payload to an `Identity`.

```ts
import {DefaultAuthenticator, SecurityConfiguration} from "@typeix/resty-security";
import {JwtTokenChecker, JwtVerifier} from "@typeix/resty-security";

const verifier = new JwtVerifier({
  algorithms: ["HS256"],
  secret: process.env.JWT_SECRET,
  issuer: "https://auth.example.com",
  audience: "api",
  clockTolerance: 5,          // seconds
  minValidity: 10,            // refuse a token that expires within 10s
  grantsClaim: "grants",
  attributesClaim: "attributes"
});

@SecurityConfiguration({
  authenticator: {
    provide: DefaultAuthenticator,
    useFactory: () => new DefaultAuthenticator([new JwtTokenChecker(verifier)])
  },
  guards: guards => guards
    .match("/health", "allow()")
    .anyRequest("identified()")
})
@RootModule({shared_providers: [], controllers: [ArticleController]})
class Application {}
```

A caller sends `Authorization: Bearer <token>`. A token that fails any check answers `null` from the checker, so the
chain returns **401** — it never throws, so a bad token cannot become a 500. If a checker itself throws, the chain
treats it as a failed authentication and also answers **401**. An identity whose `expiresAt` is in the past is
rejected by `isIdentityValid` and falls back to the guest identity.

```json
{
  "sub": "ada",
  "grants": ["ROLE_EDITOR", "article:write"],
  "attributes": {"tenant": "acme"},
  "iss": "https://auth.example.com",
  "aud": "api",
  "exp": 1767225600
}
```

| Option | Meaning |
|---|---|
| `algorithms` | **required** allowlist, e.g. `["HS256"]` or `["RS256","RS384"]` |
| `secret` | HMAC secret for `HS*` |
| `publicKey` | PEM public key for `RS*` |
| `issuer` | expected `iss`, checked when set |
| `audience` | expected `aud`, a string or a list, checked when set |
| `clockTolerance` | seconds of skew allowed for `exp` and `nbf`, default `0` |
| `minValidity` | refuse a token expiring sooner than this many seconds |
| `grantsClaim` | claim holding grants, default `grants` |
| `attributesClaim` | claim holding attributes, default `attributes` |
| `rolePrefix` | prefix added to a grant that lacks it, e.g. `ROLE_` |
| `mapClaims` | build the identity yourself, wins over the default mapping |
| `now` | injectable clock, for tests |

`sub` becomes `Identity.name`, `iat`/`exp` become `issuedAt`/`expiresAt` in milliseconds, and a token without `sub` is
rejected.

**Supported algorithms:** `HS256`, `HS384`, `HS512` (shared secret) and `RS256`, `RS384`, `RS512` (public key). `none`
and everything else is refused at construction, never at request time.

#### The algorithm trap

The header `alg` is checked **against the allowlist only** — it never selects a verification path beyond that. Without
the allowlist an `RS256` service would accept an `HS256` token whose "secret" is the *public key*, which the attacker
already has. The verifier refuses that token because `HS256` is not in `["RS256"]`:

```ts
// forged: alg HS256, signed with the RSA public key as an HMAC secret
// an RS256 configuration rejects it with code "algorithm"
```

The same reasoning rejects `alg: "none"` and an RS token whose header was downgraded to `HS`. All three are covered by
tests.

#### Asymmetric keys

```ts
const verifier = new JwtVerifier({
  algorithms: ["RS256"],
  publicKey: readFileSync("./keys/public.pem")     // never the private key
});
```

`JwtVerifier` only ever needs the **public** key, so a service can verify tokens it cannot mint.

#### Issuing a token

`signJwt` is included so issuing and verifying agree on the encoding, and so tests do not have to hand-build a token:

```ts
import {signJwt} from "@typeix/resty-security";

const token = signJwt(
  {sub: "ada", grants: ["ROLE_EDITOR"], iss: "https://auth.example.com", aud: "api"},
  {algorithm: "HS256", secret: process.env.JWT_SECRET, expiresIn: 3600}
);
```

`RS256` works the same way with `privateKey` instead of `secret`. It is not meant as a full identity provider: no
refresh tokens, no revocation, no key rotation.

#### Rotating keys

`kid` is decoded into `header.kid` but this package does not select a key from it. For rotation, dispatch yourself:

```ts
import {CredentialChecker, Identity} from "@typeix/resty-security";
import {base64urlDecodeString, JwtVerifier} from "@typeix/resty-security";

class RotatingChecker implements CredentialChecker {
  constructor(private readonly byKid: Map<string, JwtVerifier>) {
  }

  supports(kind: string): boolean {
    return kind === "token";
  }

  async check(value: string): Promise<Identity | null> {
    const header = value.split(".")[0];
    if (header === undefined) {
      return null;
    }
    const {kid} = JSON.parse(base64urlDecodeString(header));
    const verifier = this.byKid.get(kid);
    return verifier === undefined ? null : await verifier.resolve(value);
  }
}

const checker = new RotatingChecker(new Map([
  ["k1", new JwtVerifier({algorithms: ["RS256"], publicKey: key1})],
  ["k2", new JwtVerifier({algorithms: ["RS256"], publicKey: key2})]
]));
```

An unknown `kid` is a rejection, not a fallback to another key.

### Building the authenticator through DI

`DefaultAuthenticator` is injectable, so the injector owns the instance: declare it once in the root module and the
factory only registers checkers on it. No token, no provider list, no factory provider of your own:

```ts
@Injectable()
class UsersStore implements IdentityStore {
  async find(name: string): Promise<Identity | null> {
    return name === "ada" ? identityOf({name, grants: ["ROLE_EDITOR"]}) : null;
  }

  async passwordOf(name: string): Promise<string | null> {
    return name === "ada" ? await new ScryptPasswordHasher().hash("secret") : null;
  }
}

@SecurityConfiguration({
  /** both services come from the shared injector, in declaration order */
  authenticator: (store: UsersStore, authenticator: DefaultAuthenticator) => authenticator
    .add(new JwtTokenChecker(new JwtVerifier({algorithms: ["HS256"], secret: SECRET})))
    .add(new LoginChecker(store, new ScryptPasswordHasher())),
  guards: guards => guards.anyRequest("identified()")
})
@RootModule({shared_providers: [UsersStore, DefaultAuthenticator], controllers: [ArticleController]})
class Application {}
```

`pipeServer(server, Application)` still takes no options: `@SecurityConfiguration` publishes an **after-graph
bootstrap contributor**, and `pipeServer` runs it with the root module injector once the graph exists. The chain and
`@Inject(DefaultAuthenticator)` resolve to the same object, so a controller can read what the contributor configured.

Two details the wiring depends on:

- **Order matters when `providers` is omitted.** The factory's parameters are the shared providers in declaration
  order, so list the services it needs first — or name them explicitly with
  `providers: [UsersStore, DefaultAuthenticator]` when the order does not match.
- **The positional list is the decorated class's own `shared_providers`.** `shared_providers` may now be declared by
  any module of the graph, but the parameter list is read from the class carrying `@SecurityConfiguration` — normally
  the root module. When the services live in an imported module, name them with `providers: [...]` instead of relying
  on the declaration order.
- **The instance is built by the injector, but not through `useClass`.** `DefaultAuthenticator` takes a collection
  of checkers, and the injector resolves every constructor parameter as a provider ("No provider Array"). So
  `@SecurityConfiguration` changes *how* that one shared provider is built — the entry stays in `shared_providers`
  under the same token, now with a zero-arg factory — and nothing is removed. `add()` is still how checkers are
  registered, and the class keeps its public constructor for hand-made instances.

Because the entry stays shared, it remains reachable in **every** module: a controller in an imported feature module
injects `DefaultAuthenticator` and `UsersStore` and gets the very same instances the guard chain uses — one
authenticator, one store, no second copy.

The provider object form works too, and it is the one to prefer: `provide` names the token, `useFactory` builds the
value.

```ts
@SecurityConfiguration({
  authenticator: {
    provide: DefaultAuthenticator,
    useFactory: () => new DefaultAuthenticator([new TokenChecker(verifyOpaqueToken)])
  },
  guards: guards => guards.anyRequest("identified()")
})
```

| Option | Meaning |
|---|---|
| `authenticator` | a provider (`useFactory` preferred, `useValue` and `useClass` also accepted) or a factory `(deps...) => DefaultAuthenticator` |
| `providers` | optional; dependencies passed to the factory when they are not in `shared_providers`, or in another order |

`useClass` constructs the class with no arguments, so a class with its own dependencies belongs in `useFactory` —
`DefaultAuthenticator` itself is the exception, it is normalized to a zero-arg factory. `useValue` still works for a
value you already hold, but a factory keeps construction where the injector can see it and reads the same at the call
site as every other example here.

Two rules the implementation relies on, both learned the hard way:

- **The factory must be synchronous.** `createFactory` in the sync injector does not `await`, so an `async` factory
  would hand the chain a promise. The same reason makes a declarative authenticator be materialized eagerly instead
  of through the asynchronous `createAndResolve`.
- **Everything is declared, nothing is pre-resolved.** A provider or a factory is resolved at boot by the injector;
  the shape is `{provide: DefaultAuthenticator, useFactory: () => instance}`.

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
  authenticator: {
    provide: DefaultAuthenticator,
    useFactory: () => new DefaultAuthenticator([new LoginChecker(new UsersStore(), new ScryptPasswordHasher())])
  },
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
    .anyRequest("deny()")
})
@RootModule({shared_providers: [], controllers: [ApiController]})
class Application {}
```

`deny()` on the fallback means anything not matched is denied, including a path somebody adds later.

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
const authenticator = {
  provide: DefaultAuthenticator,
  useFactory: () => new DefaultAuthenticator()
    .add(new LoginChecker(new UsersStore(), new ScryptPasswordHasher()))   // Basic login
    .add(new TokenChecker(token => resolveApiToken(token)))                // Bearer token
    .add(new TokenChecker(token => resolveServiceToken(token)))            // second bearer source
};
```

### An authenticator shared across modules

`DefaultAuthenticator` is injectable. Declare it in `shared_providers` next to the services its checkers need, and
`@SecurityConfiguration` asks the injector for both, passing them to the factory in declaration order — no
`providers` list, no token, no factory provider of your own:

```ts
import {createServer} from "http";
import {Controller, GET, Inject, Injectable, Module, pipeServer, RootModule} from "@typeix/resty";
import {
  DefaultAuthenticator, Identity, IdentityStore, JwtTokenChecker, JwtVerifier,
  LoginChecker, ScryptPasswordHasher, SecurityConfiguration, identityOf
} from "@typeix/resty-security";

@Injectable()
class UsersStore implements IdentityStore {
  async find(name: string): Promise<Identity | null> {
    const user = await db.users.byName(name);
    return user === null ? null : identityOf({name: user.name, grants: user.roles});
  }

  async passwordOf(name: string): Promise<string | null> {
    return db.users.passwordHashOf(name);
  }
}

const SECRET = process.env.JWT_SECRET as string;

@SecurityConfiguration({
  /** `store` and `authenticator` are the shared providers, in this order */
  authenticator: (store: UsersStore, authenticator: DefaultAuthenticator) => authenticator
    .add(new JwtTokenChecker(new JwtVerifier({algorithms: ["HS256"], secret: SECRET})))
    .add(new LoginChecker(store, new ScryptPasswordHasher())),
  guards: guards => guards
    .match("/health", "allow()")
    .anyRequest("identified()")
})
@RootModule({
  shared_providers: [UsersStore, DefaultAuthenticator],
  controllers: [AuthController],
  imports: [ArticlesModule]
})
class Application {
}

@Controller({path: "/session"})
class AuthController {
  constructor(@Inject(DefaultAuthenticator) private readonly authenticator: DefaultAuthenticator) {
  }

  @GET()
  me(): object {
    /** the same instance the guard chain uses */
    return {checkers: (this.authenticator as unknown as {checkers: Array<unknown>}).checkers.length};
  }
}

@Module({providers: [], controllers: [ArticlesController]})
class ArticlesModule {
}
```

A controller in an imported module needs nothing extra: `@Inject(DefaultAuthenticator)` and `@Inject(UsersStore)`
resolve through the shared injector to the very instances the chain uses — one authenticator, one store, no second
copy. That is the point of listing them as *shared* providers.

Two things to keep in mind:

- **Declaration order is the argument order** when `providers` is omitted. Put `UsersStore` before
  `DefaultAuthenticator` because the factory takes the store first. A factory that declares more parameters than the
  module shares fails at boot with a message naming the option instead of passing `undefined` into a checker.
- **`DefaultAuthenticator` keeps its public constructor**, so `new DefaultAuthenticator([...])` still works for a
  hand-built authenticator; in the DI form, checkers are added with `add()` on the injector-built instance.

Only when the order does not match, or when a factory needs a token that is not shared, name the dependencies
explicitly:

```ts
@SecurityConfiguration({
  providers: [ScryptPasswordHasher, UsersStore, DefaultAuthenticator],
  authenticator: (hasher: ScryptPasswordHasher, store: UsersStore, authenticator: DefaultAuthenticator) =>
    authenticator.add(new LoginChecker(store, hasher)),
  guards: guards => guards.anyRequest("identified()")
})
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
    .match("/health", "allow()")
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

### A custom credential checker

`CredentialChecker` is the seam for any credential shape this package does not ship. A checker answers
`supports(kind)` and `check(value)`; returning `null` is a rejection, and the authenticator tries the next checker.

```ts
import {CredentialChecker, DefaultAuthenticator, Identity, identityOf} from "@typeix/resty-security";

/** `X-Api-Key: <org>:<secret>`, resolved against a per-tenant table */
class ApiKeyChecker implements CredentialChecker {
  constructor(private readonly keys: Map<string, {org: string; grants: Array<string>}>) {
  }

  supports(kind: string): boolean {
    return kind === "token";
  }

  async check(value: string): Promise<Identity | null> {
    const record = this.keys.get(value);
    if (record === undefined) {
      return null;
    }
    return identityOf({
      name: `key:${record.org}`,
      grants: record.grants,
      attributes: {tenant: record.org, kind: "api-key"}
    });
  }
}

const authenticator = {
  provide: DefaultAuthenticator,
  useFactory: () => new DefaultAuthenticator()
    .add(new ApiKeyChecker(new Map([
      ["acme:abc123", {org: "acme", grants: ["ROLE_SERVICE", "catalog:read"]}]
    ])))
};
```

Checkers are additive, so an API key and a JWT can coexist:

```ts
const authenticator = {
  provide: DefaultAuthenticator,
  useFactory: () => new DefaultAuthenticator()
    .add(new JwtTokenChecker(verifier))
    .add(new ApiKeyChecker(keys))
    .add(new LoginChecker(store, hasher))
};
```

### A custom identity store

`IdentityStore` is the only thing the login path needs from the application: "who has this name" and "what is their
stored hash". Nothing else is prescribed.

```ts
import {Identity, IdentityStore, identityOf} from "@typeix/resty-security";

class PrismaIdentityStore implements IdentityStore {
  async find(name: string): Promise<Identity | null> {
    const user = await prisma.user.findUnique({
      where: {name},
      include: {roles: {include: {role: true}}}
    });
    if (user === null || user.disabled) {
      /** a disabled account is simply not an identity */
      return null;
    }
    return identityOf({
      name: user.name,
      /** store grants already prefixed, `inGrant("EDITOR")` checks `ROLE_EDITOR` */
      grants: user.roles.map(entry => entry.role.name),
      attributes: {tenant: user.tenantSlug, email: user.email}
    });
  }

  async passwordOf(name: string): Promise<string | null> {
    const user = await prisma.user.findUnique({where: {name}, select: {passwordHash: true}});
    return user?.passwordHash ?? null;
  }
}
```

`find` returning `null` is a rejection, so a locked or disabled account needs no special handling in the chain.

### Multi-tenant isolation

Tenant isolation is a rule reading an attribute the store puts on the identity, not a separate mechanism:

```ts
@SecurityConfiguration({
  authenticator,
  guards: guards => guards
    .match("/t/<tenant>/public/**", "allow()")
    .match("/t/<tenant>/**", "#tenant == identity.tenant")
    .match("/admin/**", "inGrant('ADMIN')")
    .anyRequest("identified()")
})
```

A caller from `acme` can only reach `/t/acme/...`. Pair it with a `header('x-tenant')` check when the tenant also
arrives as a header:

```ts
.match("/api/**", "header('x-tenant') == identity.tenant")
```

### Reading the identity outside a handler

`@CurrentIdentity()` needs a handler parameter. In a service, read the `IdentityContext` from the request injector —
declare the service in `@Controller({providers: [...]})` so it is request scoped:

```ts
import {Identity, IdentityContext, IDENTITY_CONTEXT} from "@typeix/resty-security";

@Injectable()
class AuditService {
  @Inject() private injector!: Injector;

  actor(): string {
    const context = this.injector.has(IDENTITY_CONTEXT) ?
      this.injector.get(IDENTITY_CONTEXT) as IdentityContext :
      undefined;
    return context?.identity.name ?? "guest";
  }

  isEditor(): boolean {
    const context = this.injector.has(IDENTITY_CONTEXT) ?
      this.injector.get(IDENTITY_CONTEXT) as IdentityContext :
      undefined;
    return context?.holds("ROLE_EDITOR") ?? false;
  }
}
```

The context is a mutable holder the chain writes into; `IDENTITY` is the resolved value. Both live on the request
injector and die with the request.

### A custom guard interceptor

`GuardMethodInterceptor` is the class `@Guard` and `@GuardResult` register. When a rule needs to inspect the method
metadata itself, register your own `createMethodInterceptor` and read the same `decoratorArgs` contract:

```ts
import {createMethodInterceptor} from "@typeix/di";
import {Identity, IDENTITY} from "@typeix/resty-security";

class FeatureFlagInterceptor {
  async invoke(method: any): Promise<any> {
    const flag = method.decoratorArgs?.flag;
    const identity: Identity = method.injector.get(IDENTITY);
    if (flags.isOff(flag, identity)) {
      /** returning a value stops the handler, exactly like a denial */
      return {message: `Feature ${flag} is off`, statusCode: 403};
    }
    return await method.invoke();
  }
}

/** usage */
function FeatureFlag(flag: string): MethodDecorator {
  return createMethodInterceptor(FeatureFlag, FeatureFlagInterceptor, {flag});
}
```

`method.decoratorArgs` is the third argument passed to `createMethodInterceptor`, and `method.invoke()` (never
`invokeWithArgs()` with no arguments) preserves the handler parameters.

### Identity helpers

```ts
import {
  GUEST_IDENTITY, guestIdentity, grantForRole, identityOf, isIdentityValid
} from "@typeix/resty-security";

identityOf({name: "ada", grants: ["ROLE_EDITOR"]});        // authenticated defaults to true
guestIdentity({tenant: "public"});                          // authenticated false, with attributes
grantForRole("EDITOR");                                     // "ROLE_EDITOR"
grantForRole("EDITOR", "G:");                               // "G:EDITOR"

const identity = identityOf({name: "ada", expiresAt: Date.now() + 60_000});
isIdentityValid(identity);                                  // true, false once expired or a guest
GUEST_IDENTITY;                                             // the shared frozen guest
```

`isIdentityValid` is membership-independent: it answers "is this a live authenticated identity", which is useful when
you cache an identity yourself.

### Testing a secured endpoint

Two levels, and both are worth having. Rules can be asserted without a server; the chain can be asserted against a
real one:

```ts
import {createServer} from "http";
import {pipeServer} from "@typeix/resty";
import {signJwt} from "@typeix/resty-security";

describe("articles", () => {
  let server: ReturnType<typeof createServer>;
  let port: number;

  beforeAll(async () => {
    server = createServer();
    await pipeServer(server, Application);
    port = await new Promise<number>(resolve => server.listen(0, () => {
      resolve((server.address() as AddressInfo).port);
    }));
  });

  afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));

  it("answers 401 without a token", async () => {
    expect((await request(port, "/articles")).status).toBe(401);
  });

  it("answers 403 for a token without the grant", async () => {
    const token = signJwt({sub: "bob", grants: ["ROLE_VIEWER"]}, {secret: SECRET, expiresIn: 60});
    expect((await request(port, "/articles", {authorization: `Bearer ${token}`})).status).toBe(403);
  });

  it("answers 200 for a valid token", async () => {
    const token = signJwt({sub: "ada", grants: ["article:write"]}, {secret: SECRET, expiresIn: 60});
    expect((await request(port, "/articles", {authorization: `Bearer ${token}`})).status).toBe(200);
  });
});
```

`signJwt` exists partly for this: a test that mints its own token through the same library keeps the assertion honest.

### Putting it together

A complete application: JWT plus login, a tenant rule, method rules, docs behind a grant, and GraphQL on the same
chain.

```ts
import {createServer} from "http";
import {Controller, DELETE, GET, Inject, Injectable, PathParam, pipeServer, POST, RootModule} from "@typeix/resty";
import {pipeSwagger} from "@typeix/resty-swagger";
import {pipeGraphQL} from "@typeix/resty-graphql";
import {
  CurrentIdentity, DefaultAuthenticator, Guard, GuardResult, Identity, IdentityStore,
  JwtTokenChecker, JwtVerifier, LoginChecker, ScryptPasswordHasher,
  SecurityConfiguration, buildGuards, identityOf
} from "@typeix/resty-security";

const SECRET = process.env.JWT_SECRET as string;

@Injectable()
class UsersStore implements IdentityStore {
  async find(name: string): Promise<Identity | null> {
    return name === "ada" ? identityOf({name, grants: ["ROLE_EDITOR", "article:write"]}) : null;
  }

  async passwordOf(name: string): Promise<string | null> {
    return name === "ada" ? process.env.ADA_HASH ?? null : null;
  }
}

const AUTHENTICATOR = "AppAuthenticator";

@Controller({path: "/articles"})
class ArticlesController {

  @GET("/<id>")
  @Guard("inGrant('EDITOR')")
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  read(@PathParam("id") id: string): object {
    return {id, owner: id};
  }

  @POST()
  @Guard("may('article:write')")
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  create(body: object): object {
    return {created: true};
  }

  @DELETE("/<id>")
  @Guard("may('article:delete')")
  @GuardResult("result.owner == identity.name")
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  remove(@PathParam("id") id: string): object {
    return {owner: "ada"};
  }

  @GET("/me")
  me(@CurrentIdentity() who: Identity): object {
    return {name: who.name, grants: who.grants};
  }
}

@SecurityConfiguration({
  authenticator: (userStore: UsersStore, authenticator: DefaultAuthenticator) => authenticator
    .add(new JwtTokenChecker(new JwtVerifier({
      algorithms: ["HS256"],
      secret: SECRET,
      issuer: "https://auth.example.com",
      audience: "api"
    })))
    .add(new LoginChecker(userStore, new ScryptPasswordHasher())),
  guards: guards => guards
    .match("/health", "allow()")
    .match("/docs/**", "inGrant('DEVELOPER')")
    .match("/articles", "may('article:write')", ["POST"])
    .match("/articles/<id>", "method != 'DELETE' or may('article:delete')")
    .anyRequest("identified()")
})
@RootModule({shared_providers: [UsersStore, DefaultAuthenticator], controllers: [ArticlesController]})
class Application {
}

const server = createServer();
await pipeServer(server, Application);
await pipeSwagger(server, Application, {path: "/docs"});
await pipeGraphQL(server, Application, {path: "/graphql"});
server.listen(3000);
```

### Method rules examples

```ts
@Controller({path: "/articles"})
class ArticlesController {

  /** route rule already allowed any identified caller, this narrows it further */
  @GET("/<id>")
  @Guard("inGrant('EDITOR')")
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

`@SecurityConfiguration` publishes the chain as a bootstrap contributor, but `ServerConfig.interceptors` is public if you
prefer to wire it yourself:

```ts
import {DefaultAuthenticator, GuardChain, TokenChecker, buildGuards} from "@typeix/resty-security";

/** the chain takes the instance directly, not a provider: DI is not involved on this path */
const authenticator = new DefaultAuthenticator().add(new TokenChecker(verifyOpaqueToken));

const chain = new GuardChain({
  guards: buildGuards(guards => guards.anyRequest("identified()")),
  authenticator,
  challengeMessage: "Unauthorized",
  denialMessage: "Forbidden"
});

/**
 * The chain itself is registered as a value, not as a factory: it already carries its parsed rules,
 * and resty invokes the interceptor instance it finds. `useValue` here is about the interceptor, not
 * about the authenticator, which is built with `useFactory` in the examples above.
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
  .match("/admin/public", "allow()")                            // specific first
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
.match("/files/<path:([\\s\\S]+)>", "allow()")        // declared first, wins for /files/private too
.match("/files/private/**", "inGrant('ADMIN')")

.match("/files/private/**", "inGrant('ADMIN')")          // declared first, protects it
.match("/files/<path:([\\s\\S]+)>", "allow()")
```

Put the most specific patterns first.

### Grammar

A closed grammar, parsed once at boot. An unknown function is a startup error, never a silent allow.

| Expression | True when |
|---|---|
| `allow()` / `deny()` | always / never |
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

### Complete function reference

| Function | Arguments | Answers | Notes |
|---|---|---|---|
| `allow()` | none | `true` | the whole rule list can be bypassed; use it only for a deliberate public route |
| `deny()` | none | `false` | the explicit fallback; an unmatched request is denied anyway |
| `identified()` | none | authenticated? | false for the guest identity, even on an open route |
| `guest()` | none | anonymous? | the exact inverse of `identified()` |
| `inGrant('A','B')` | one or more strings | any role held | each argument gets the `ROLE_` prefix unless it already has one |
| `inAnyGrant('A','B')` | one or more strings | any role held | same as `inGrant`; the name documents intent |
| `may('a:b')` | one or more strings | any permission held | compared as written, no prefix |
| `mayAny('a:b')` | one or more strings | any permission held | same as `may` |
| `header('name')` | exactly one string | a value | only valid inside a comparison; case insensitive; first value when repeated |
| `query('name')` | exactly one string | a value | only valid inside a comparison |

An unknown name — including the pre-9.1 names `open()` and `closed()` — fails at boot with
`unknown rule function "open"` rather than silently denying or allowing.

### Operands and comparison

| Operand | Example | Result |
|---|---|---|
| quoted string | `'POST'`, `"acme"` | string literal, single or double quotes |
| number | `2`, `-1.5` | number literal |
| boolean | `true`, `false` | boolean literal |
| identity property | `identity.name`, `identity.tenant` | the identity field, then an attribute of the same name |
| route parameter | `#id` | the captured path parameter — route rules only |
| request field | `path`, `method` | the resolved request |
| value function | `header('x')`, `query('q')` | a request value |

There are exactly two operators, `==` and `!=`. When either side is a string the comparison is done as strings, so
`header('x-api-version') == 2` matches the header value `"2"`. Precedence is `not`/`!` first, then the comparison,
then `and`, then `or` — parentheses override it.

```ts
guards: guards => guards
  .match("/a", "not guest() and inGrant('ADMIN')")
  .match("/b", "identified() and (inGrant('ADMIN') or inGrant('SUPPORT'))")
  .match("/c", "method == 'POST' and may('article:write')")
```

`path` never includes the query string, so `path == '/articles'` also matches `/articles?page=2`. Read the query with
`query('page')`, never by comparing `path`.

### What each rule can read

| Symbol | Route rule (`match`, `anyRequest`) | `@Guard` | `@GuardResult` |
|---|---|---|---|
| `identity`, `identified()`, `guest()` | yes | yes | yes |
| `header(…)`, `query(…)` | yes | yes | yes |
| `path`, `method` | yes | yes | yes |
| `#param` | yes | **rejected at boot** | **rejected at boot** |
| `result` | not available | not available | yes |

A route rule sees the resolved route, so it is the only place a path parameter exists. A `@typeix/di` method
interceptor is built without the route, so `#id` could never resolve inside `@Guard` — it would compare `undefined` and
deny every request. Instead of that silent denial, the decorator throws when the class is defined. The first snippet is
the one that fails; the two after it are the fixes:

```ts
// fails at class definition:
// @Guard: route parameters like "#id" are only available in a route rule
// (GuardBuilder.match), not on a method; use a route rule, or compare `path`
@Guard("#id == identity.name")
read(@PathParam("id") id: string) {}
```

```ts
// move it to the route rule
guards: guards => guards.match("/articles/<id>", "#id == identity.name")

// or keep it on the method and compare the path
@Guard("path == '/articles/mine'")
read() {}
```

`@Open()` is shorthand for `@Guard("allow()")`.

## Authenticator reference

Everything `@SecurityConfiguration({authenticator})` accepts, and what each form registers.

### Every declaration form

| Form | Declaration | Resolved | Dependencies come from |
|---|---|---|---|
| factory | `authenticator: (store, auth) => auth.add(…)` | boot | shared providers in order, or `providers` |
| provider factory | `authenticator: {provide: DefaultAuthenticator, useFactory: () => …}` | boot | its own `providers` array |
| provider value | `authenticator: {provide: DefaultAuthenticator, useValue: instance}` | boot | none, handed over as is |
| provider class | `authenticator: {provide: Token, useClass: ZeroArgAuthenticator}` | boot | none, constructed with no arguments |
| none | omit `authenticator` | – | every caller is a guest |

A bare instance is **not** accepted — a pre-built authenticator is a value provider:

```ts
// rejected at declaration time
authenticator: new DefaultAuthenticator([new TokenChecker(verify)])
// @SecurityConfiguration: authenticator must be a provider or a factory -
// use {provide: DefaultAuthenticator, useFactory: () => instance}

// accepted
authenticator: {provide: DefaultAuthenticator, useFactory: () => new DefaultAuthenticator([new TokenChecker(verify)])}
```

### Where the arguments come from

The factory form receives its parameters positionally, and there are three sources, in priority order:

| Source | When | Order |
|---|---|---|
| `providers` on the config | declared | exactly as declared |
| the decorated class's `shared_providers` | `providers` omitted | declaration order, sliced to the factory's arity |
| the provider's own `providers` | provider factory | as declared on the provider |

```ts
// shared order
@RootModule({shared_providers: [UsersStore, DefaultAuthenticator]})
authenticator: (store: UsersStore, authenticator: DefaultAuthenticator) => …

// explicit order, when the shared order does not match
providers: [ScryptPasswordHasher, UsersStore, DefaultAuthenticator]
authenticator: (hasher: ScryptPasswordHasher, store: UsersStore, authenticator: DefaultAuthenticator) => …
```

A factory is an arrow function with no parameter metadata, so the arity is all this package can see. Declaring fewer
providers than parameters is a boot error naming both numbers; declaring more is fine and the surplus is ignored. A
zero-argument factory ignores the shared list entirely.

### Reuse, not duplication

An authenticator the application already registered is **reused**:

```ts
@RootModule({
  shared_providers: [{
    provide: DefaultAuthenticator,
    useFactory: () => new DefaultAuthenticator([new JwtTokenChecker(verifier)])
  }]
})
```

- The declared `authenticator` is then only a fallback: if its token already resolves, its factory is never invoked.
- A **bare** `DefaultAuthenticator` in `shared_providers` is normalized to a zero-arg factory, because `useClass` is
  the one injector path that reads `design:paramtypes`, and the class takes a `checkers` array.
- A provider **you wrote** under that token is left alone — including its own `useFactory` and dependencies. Only the
  bare class and the redundant `{provide, useClass}` spelling are normalized.
- Nothing is removed from `shared_providers`, so the instance stays reachable from **every** module.

### What is registered

| Token | Value | Why |
|---|---|---|
| `DefaultAuthenticator` (or the provider's own `provide`) | the instance the chain uses | so `@Inject(DefaultAuthenticator)` is the same object, not a second one |
| `GuardChain` | the chain, as a **value** | resty invokes the interceptor instance; an authenticator placed in the interceptor list would be treated as an interceptor |
| `providers` entries | only when the token does not already resolve | a duplicate throws `… is already defined in injector` |

### Common mistakes

| Symptom | Cause | Fix |
|---|---|---|
| `… must be a provider or a factory` at class definition | a bare instance was passed | wrap it in `{provide: DefaultAuthenticator, useFactory: () => instance}` |
| `No provider Array on class Array` at boot | `useClass` on a class with a collection constructor parameter | use a zero-arg `useFactory` |
| `the authenticator factory declares 2 dependencies, but only 1 provider(s) are available` | shared list shorter than the arity | add the service to `shared_providers`, or declare `providers` |
| `DefaultAuthenticator is already defined in injector` | the same token in `providers` **and** registered elsewhere | remove it from `providers`; an existing registration is reused automatically |
| 404 on every route | a boot error surfaced as a missing route | read the server log; resty maps DI failures to 404 |
| the chain sees a promise | an `async` factory | the factory must be synchronous |

## Credentials

`DefaultAuthenticator` holds the checkers. The first one that supports the credential kind and answers non-null wins.

```ts
const authenticator = {
  provide: DefaultAuthenticator,
  useFactory: () => new DefaultAuthenticator()
    .add(new LoginChecker(usersStore, hasher))             // kind "login", from Basic or a login form
    .add(new TokenChecker(token => verifyJwt(token)))      // kind "token", from Bearer
};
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
  @Guard("inGrant('EDITOR')")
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

## CORS

Cross-origin resource sharing is declared on `@SecurityConfiguration`, and the headers are written by the guard chain,
so they reach every route the chain covers.

```ts
@SecurityConfiguration({
  cors: {
    origins: ["https://app.example.com"],     // or "*", or a RegExp per entry
    methods: ["GET", "POST", "DELETE"],
    headers: ["content-type", "authorization"],
    credentials: true,
    maxAge: 600
  },
  guards: guards => guards.anyRequest("identified()")
})
```

| Option | Type | Default | Notes |
|---|---|---|---|
| `origins` | `"*"` or `Array<string \| RegExp>` | **required** | `"*"` with `credentials: true` throws at declaration |
| `methods` | `Array<string>` | `GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS` | advertised on a preflight |
| `headers` | `Array<string>` | `content-type, authorization` | used when a preflight does not ask for any |
| `exposeHeaders` | `Array<string>` | – | response headers a browser may hand to script |
| `credentials` | `boolean` | `false` | forces the origin to be echoed instead of `*` |
| `maxAge` | `number` | – | seconds a browser may cache the preflight |

### What it writes

| Request | Result |
|---|---|
| no `Origin` header | nothing |
| allowed origin | `access-control-allow-origin`, `vary: origin` |
| rejected origin | `vary: origin` **only** |
| real preflight | the above plus `allow-methods`, `allow-headers`, `max-age` |

Three details where the obvious implementation is wrong:

- **`credentials: true` echoes the origin.** A browser refuses `Access-Control-Allow-Origin: *` on a credentialed
  request, so `*` would silently break cookies and `authorization`.
- **`Vary: Origin` is always written**, including for a rejected origin. Without it a shared cache can serve one
  origin's response to another.
- **Headers go on denials too.** A `401` or `403` without them is indistinguishable from a network failure to the
  browser. They do **not** reach a `404`: the router answers that before the chain runs, so an unknown path carries no
  CORS header. A browser then reports a network error for a missing route, which is acceptable — but if you need the
  status visible to script, register an `@OnError` handler and set the headers there.
- **`Vary` is appended, not replaced.** `Vary` is a list; overwriting it would drop what a compression or proxy layer
  put there, and a cache keys on the whole list.
- **`origins: "*"` with `credentials: true` is refused at declaration**, because it means "any site may send cookies"
  and a browser will not accept `Access-Control-Allow-Origin: *` on a credentialed request anyway.

### Preflight

A preflight is an `OPTIONS` request that no route claims — `OPTIONS /articles` against a `GET /articles` route. The
router matches methods strictly, so it answers `404` before any interceptor runs, which means a CORS layer in the chain
alone would never see the preflight and the browser would never send the real request.

`@SecurityConfiguration({cors})` therefore also registers a `CorsPreflightRule` on the router, in the `OPTIONS` bucket:

| Request | Result |
|---|---|
| real preflight, allowed origin | `204` with the headers |
| real preflight, rejected origin | `403` without `access-control-allow-origin` |
| `OPTIONS` without `Origin` and `Access-Control-Request-Method` | not claimed, the request continues |

The last row matters: a plain `OPTIONS` is **not** a preflight, so an application's own `@OPTIONS` handler still serves
it.

!!! warning "CORS is not authorization"

    It tells a browser whether to hand a response to script. `curl`, a server-side client and a native app ignore
    every header above. `@Guard` still decides who gets data.

## CSRF

Cross-site request forgery protection, two independent checks:

```ts
@SecurityConfiguration({
  csrf: {
    cookie: {name: "csrf", sameSite: "lax", secure: true},
    header: "x-csrf-token",
    methods: ["POST", "PUT", "PATCH", "DELETE"],
    checkOrigin: true
  },
  guards: guards => guards.anyRequest("identified()")
})
```

| Option | Type | Default | Notes |
|---|---|---|---|
| `cookie` | `CsrfCookieConfig` | `{name: "csrf", sameSite: "lax", httpOnly: false}` | `httpOnly` **must** stay `false`, the page has to echo the token |
| `header` | `string` | `x-csrf-token` | where the client puts the token |
| `methods` | `Array<string>` | `POST, PUT, PATCH, DELETE` | safe methods are never checked |
| `checkOrigin` | `boolean` | `true` | also verify `Origin`/`Referer` |
| `allowedOrigins` | `Array<string \| RegExp>` | – | defaults to comparing against the `host` header |
| `tokenLength` | `number` | `32` | bytes of randomness, hex encoded |

### How it behaves

| Request | Result |
|---|---|
| `GET` | issues the cookie when absent, never checked |
| state-changing, cross-site `Origin` | `403` `Forbidden: cross-origin request from "…"` |
| state-changing, no `Origin` and no `Referer` | `403` `Forbidden: missing origin` |
| state-changing, no token header | `403` `Forbidden: missing csrf token` |
| state-changing, token ≠ cookie | `403` `Forbidden: invalid csrf token` |
| state-changing, token = cookie | the handler runs |

The token is compared with `timingSafeEqual` after a length check, so a mismatch cannot be found byte by byte.

### Client side

The cookie is readable by script on purpose: that is what a double-submit token needs. Read it and echo it:

```ts
const token = document.cookie
  .split("; ")
  .find(row => row.startsWith("csrf="))
  ?.split("=")[1];

await fetch("/articles", {
  method: "POST",
  headers: {"content-type": "application/json", "x-csrf-token": token ?? ""},
  body: JSON.stringify({title: "hello"})
});
```

!!! warning "What CSRF protection does not do"

    - **`SameSite=Lax` already blocks the classic cross-site form POST** in every current browser. Set it, and this
      layer is the second line rather than the first.
    - **A synchronizer token needs server-side session state**, which typeix has no store for. This is a double-submit
      and origin check, not a session-bound token.
    - **No CSRF scheme survives same-site XSS** — that is a CSP and output-encoding problem.

## How it attaches to the application

`pipeServer(server, Application)` takes no configuration. `@SecurityConfiguration` publishes the chain as an
`after-graph` bootstrap contributor on the decorated class, which `pipeServer` reads into the server configuration, so
one chain covers every route:

```
@SecurityConfiguration  →  an after-graph bootstrap contributor on the class
                        →  ServerConfig.interceptors
                        →  every createRouteHandler route, including /docs and /graphql
```

The contributor runs once the module graph exists, which is why the authenticator may depend on application services.
It is the same channel every other package uses — `addBootstrapContributors` from `@typeix/modules` — rather than a
metadata key of this package's own.

The same mechanism lets you register a chain explicitly if you prefer:

```ts
await pipeServer(server, Application, {interceptors: [new GuardChain(options)]});
```

## Diagnostics and failure modes

Everything below fails **at boot**, when the class is defined or the server is wired — never at request time.

### Error catalogue

| Message | Raised by | Cause | Fix |
|---|---|---|---|
| `@SecurityConfiguration: guards is required` | the decorator | `guards` missing or not a function | pass `guards: g => …` |
| `@SecurityConfiguration: authenticator must be a provider or a factory - use {provide: DefaultAuthenticator, useFactory: () => instance}` | the builder | a bare instance was passed | wrap it in a provider |
| `@SecurityConfiguration: the authenticator factory declares 2 dependencies, but only 1 provider(s) are available` | the builder | the shared list is shorter than the factory's arity | add the service to `shared_providers`, or declare `providers` |
| `unknown rule function "hasRole"` (+ the accepted names) | the parser | a name outside the grammar, including `open()`/`closed()` | use `inGrant`, `allow()`, `deny()` … |
| `"inGrant" expects string arguments` | the parser | `inGrant(EDITOR)` without quotes | quote every argument |
| `"header" expects one string argument` | the parser | `header()` or `header(1)` | `header('x-api-version')` |
| `a rule must be a function call or a comparison` | the parser | a bare value function, e.g. `header('x')` | use it inside a comparison |
| `rule expression is empty` | the parser | `""` or whitespace | remove the rule or give it one |
| `a rule was declared after anyRequest(), it could never match; order rules from specific to general` | `GuardBuilder` | `match` after `anyRequest` | move `anyRequest` last |
| `anyRequest() was called twice` | `GuardBuilder` | two fallbacks | keep one |
| `@Guard: route parameters like "#id" are only available in a route rule (GuardBuilder.match), not on a method` | `@Guard` / `@GuardResult` | `#param` in a method rule | move it to `match`, or compare `path` |
| `No provider Array on class Array` | the injector | `useClass` on a class with a collection parameter | use a zero-arg `useFactory` |
| `DefaultAuthenticator is already defined in injector` | the injector | the same token registered twice by hand | remove it from `providers`; an existing registration is reused |
| `ScryptPasswordHasher: cost must be a power of two greater than 1` | the hasher | an invalid cost | use a power of two above 1 |

### Runtime behaviour

- **A denial is a returned body, not a thrown error.** The chain sets the status and returns `{message, statusCode}`.
  A thrown `RouterError` would be re-dispatched to the error route; with no `@OnError` route the router now keeps
  the original status instead of overwriting it with a 404.
- **401 vs 403.** An anonymous caller that is denied gets `401`; an identified caller that is denied gets `403`. The
  body is `challengeMessage` / `denialMessage`.
- **A request that matches no rule is denied**, with the same `401`/`403` split.
- **A method rule throws `RouterError(403)`**, which the chain translates back into a status, so the handler result
  never leaks on a denial.
- **A 404 on a secured route usually means a boot error.** resty maps an unresolvable provider to a not-found route;
  the server log has the real cause.
- **A malformed JWT is a rejection, not an exception.** `JwtTokenChecker` answers `null`, so the chain answers `401`.
- **An expired identity is rejected.** The chain validates the authenticated identity with `isIdentityValid`, so a
  past `expiresAt` is treated as a failed authentication.
- **A checker exception is a failed authentication.** If `authenticator.authenticate` throws, the chain catches it
  and answers `401`, never a 500 or 404.

## Testing

The suite is part of the design, not an afterthought: every documented behaviour has a spec, and coverage is enforced
by `jest` thresholds.

| Suite | What it proves |
|---|---|
| `expression/parser-spec` | tokenizer and grammar, including every rejected form |
| `expression/rule-matrix-spec` | 104 cases: every function × identity shape × request scope, plus completeness meta-tests that fail when a function is added without a case |
| `guard/guard-spec` | patterns and inline regex, method restriction, trailing slash, builder order, fallback, precedence, the boot errors |
| `guard/chain-spec` | 401/403 split, header and prefix handling, guest factory, identity propagation |
| `guard/complex-routes-spec` | parity with `@typeix/router`'s own parser on nested and inline patterns |
| `decorators/decorators-spec` | `@Guard`, `@GuardResult`, `@Open`, `@CurrentIdentity` metadata |
| `decorators/method-scope-spec` | what a method rule can read over real HTTP, and the boot error for `#param` |
| `config/security-configuration-spec` | every authenticator form, the boot errors, the published contribution |
| `config/authenticator-di-spec` | shared providers over real HTTP: `@Inject`, imported modules, one instance |
| `config/authenticator-forms-spec` | the declaration matrix: reuse, provider-local `providers`, zero-arg factory, normalization |
| `integration-spec` | a secured app over real HTTP: token, basic login, tenant rules, method rules, `path`/`query` |
| `e2e-spec` | a full app with swagger, graphql and websockets behind one chain |
| `docs-integration-spec` | `/docs` protected by the same chain |
| `jwt/jwt-spec`, `jwt/http-spec` | signature and claim validation, algorithm confusion and `alg: none` attacks |
| `benchmark-spec` | parse/eval budgets and the relationships between them |

```bash
npm test            # 17 suites, 427 specs, 100% statements/branches/functions/lines
BENCH_STRICT=1 npm test   # tight performance budgets on a quiet machine
```

## Compatibility

Renamed in 9.1.0, before the package was published — the old spellings are **not** aliases, they fail at boot:

| Was | Now | Why |
|---|---|---|
| `open()` | `allow()` | reads as a verb next to `identified()` / `guest()` |
| `closed()` | `deny()` | same |
| `authenticator: instance` | `authenticator: {provide: DefaultAuthenticator, useFactory: () => instance}` | only providers and factories are declarative |
| `authenticatorToken` | – | the provider's own `provide` is the token |
| `providers` (required for the factory form) | optional | taken from `shared_providers` in order |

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

- **Route rules match on the path and method only.** There is no per-tenant or per-header *binding* at the route
  level, but a rule can read them: `identity.tenant == 'acme'`, `header('x-tenant') == 'acme'`. Use `guestFactory` to
  attach attributes, or a `@Guard` on the method.
- **Rule selection is cached per routed request.** The guard chain receives the matched route rule from the router
  (`IResolvedRoute.rule`) and caches the selected guard rule per route, method and pathname, so warm requests
  evaluate only the winning rule and do not rescan the rule list. The first request for a route (and every call to
  the standalone `guards.allows()` helper) still does a linear first-match walk: about 0.024 µs per rule, so 400
  rules cost ~15 µs. Put the rules that match most traffic first, and prefer a small rule list over one entry per
  route.
- **`@Guard` cannot read the handler result.** It runs before the handler, so `result` is undefined and a rule that
  references it never matches. Use `@GuardResult` for anything that inspects the return value.
- **`@Guard` cannot read route parameters.** A `@typeix/di` method interceptor is constructed without the resolved
  route, so `#id` has no value there; it is rejected at boot rather than denying silently. Put the rule on the route
  with `match("/articles/<id>", "#id == …")`, or compare `path` on the method. Headers, query values, `path`, `method`
  and the identity all work in a method rule.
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
  keeps its `403` status; add an `@OnError` handler to render a custom body.
- **No refresh tokens or revocation list.** `expiresAt` is enforced by the guard chain through `isIdentityValid`,
  the rest is yours.
- **JWT: no key rotation by `kid`, no JWKS fetch.** `kid` is decoded but not used to select a key; dispatch by `kid`
  yourself across several `JwtVerifier` instances. Only `HS*` and `RS*` are supported — `ES*`, `PS*` and `EdDSA` are
  refused.
- **Websocket handshakes are not covered.** `@typeix/resty-ws` has no middleware hook; `@typeix/resty-socket-io` can
  use its own `middlewares` option.

## API index

Everything the package exports, and where it is demonstrated.

### Configuration and entry points

| Export | Purpose | Example |
|---|---|---|
| `@SecurityConfiguration(config)` | declares the rules and the credential source on the root module | [shared across modules](#an-authenticator-shared-across-modules) |
| `SecurityConfig` (type) | the accepted options: `guards`, `authenticator`, `providers`, headers and messages | [shared across modules](#an-authenticator-shared-across-modules) |
| `SecurityProviderFactory` (type) | the injector-aware builder returned when the authenticator is resolved at boot | [shared across modules](#an-authenticator-shared-across-modules) |
| `GuardChain` | the interceptor; usable directly without the decorator | [registering a chain](#registering-a-chain-without-the-decorator) |
| `GuardBuilder` · `buildGuards` | the rule list, pure and testable | [testing a rule](#testing-a-rule-without-a-server) |
| `RouteMatcher` · `routeMatcher` · `matchesRoute` · `normalizePattern` | pattern matching on its own | [patterns](#patterns) |

### Identity

| Export | Purpose | Example |
|---|---|---|
| `Identity` (type) · `identityOf` | the caller | [identity helpers](#identity-helpers) |
| `guestIdentity` · `GUEST_IDENTITY` | the anonymous caller | [anonymous access](#anonymous-access-with-attributes) |
| `IdentityContext` · `IDENTITY_CONTEXT` · `IDENTITY` | per-request holder and value token | [outside a handler](#reading-the-identity-outside-a-handler) |
| `isIdentityValid` · `grantForRole` | expiry and role-prefix helpers | [identity helpers](#identity-helpers) |

### Credentials

| Export | Purpose | Example |
|---|---|---|
| `DefaultAuthenticator` | tries checkers in order | [several credential kinds](#several-credential-kinds-at-once) |
| `CredentialChecker` (interface) | implement your own credential shape | [custom checker](#a-custom-credential-checker) |
| `IdentityStore` (interface) | where login identities come from | [custom store](#a-custom-identity-store) |
| `LoginChecker` | `Basic name:password` | [login](#login-with-a-password) |
| `TokenChecker` | opaque bearer token | [bearer token](#bearer-token) |
| `PasswordHasher` · `ScryptPasswordHasher` | hashing | [password hashing](#password-hashing) |

### JWT

| Export | Purpose | Example |
|---|---|---|
| `JwtVerifier` · `JwtError` | verify signature and claims | [JWT tokens](#jwt-tokens) |
| `JwtTokenChecker` | plug a verifier into the authenticator | [JWT tokens](#jwt-tokens) |
| `signJwt` | issue a token, and mint one in a test | [issuing a token](#issuing-a-token) |
| `base64urlEncode` · `base64urlDecode` · `base64urlDecodeString` | JOSE encoding | [rotating keys](#rotating-keys) |

### Decorators

| Export | Purpose | Example |
|---|---|---|
| `@Guard(expression)` | pre-rule on a handler | [method rules](#method-rules-examples) |
| `@GuardResult(expression)` | post-rule, sees `result` | [method rules](#method-rules-examples) |
| `@Open()` | allow the handler | [method rules](#method-rules-examples) |
| `@CurrentIdentity()` | inject the identity into a parameter | [reading the identity](#reading-the-identity-in-a-handler) |
| `GuardMethodInterceptor` | the interceptor behind `@Guard`, for a custom one | [custom guard interceptor](#a-custom-guard-interceptor) |

### Expressions

| Export | Purpose |
|---|---|
| `parseExpression` · `ExpressionNode` · `Operand` | parse once at boot |
| `evaluateExpression` · `ExpressionScope` | evaluate per request |
| `RULE_FUNCTIONS` · `VALUE_FUNCTIONS` · `REQUEST_READERS` | the grammar registries, used by the completeness test |

## License

MIT

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty-security
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
