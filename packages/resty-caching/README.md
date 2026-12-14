# @typeix/resty-caching

Declarative caching for the [typeix](https://typeix.com) framework, optimised for Redis.

A method is annotated, the framework caches its result, and an update invalidates what the read
cached. There is no proxy, no decorator on a controller only and no HTTP dependency: `@Cached` is a
dependency injection **method interceptor**, so it works on a service, a repository, a controller
method, a gRPC handler or a Kafka handler with the same three lines.

The one rule that applies everywhere: **a method that returns `undefined` is never cached.** The DI
executor treats `undefined` as "not computed yet" and would run the method again, so the hub declines
to store it rather than write an entry that can never be served. A handler that returns nothing to
cache therefore runs on every call — on a Kafka consumer this is the common case, and it looks like a
broken cache because nothing fails. Give the method a return value, or accept that it is not cacheable.

```ts
@Injectable()
class UserService {
  @Cached("user", {key: ([id]) => id, tags: ([id]) => [`user:${id}`]})
  async find(id: string): Promise<User> {
    return this.repo.find(id);
  }

  @CacheWrite("user", {key: ([user]) => user.id, tags: ([user]) => [`user:${user.id}`]})
  async save(user: User): Promise<User> {
    return this.repo.save(user);
  }

  @CacheDrop("user", {key: ([id]) => id})
  async remove(id: string): Promise<void> {
    return this.repo.remove(id);
  }
}
```

## Contents

- [Install](#install)
- [Quick start](#quick-start)
- [The three decorators](#the-three-decorators)
- [Keys](#keys)
- [Tags](#tags)
- [Policies and stores](#policies-and-stores)
- [Redis](#redis)
- [Failure behaviour](#failure-behaviour)
- [Boot errors](#boot-errors)
- [Statistics](#statistics)
- [Reference](#reference)
- [Compatibility](#compatibility)

## Install

```bash
npm install @typeix/resty-caching
```

No Redis client is installed by the package. A Redis deployment passes the client it already owns —
see [Redis](#redis).

## Quick start

```ts
import {Module, RootModule} from "@typeix/resty";
import {CachingConfiguration} from "@typeix/resty-caching";

@CachingConfiguration({
  stores: {primary: {type: "memory"}},
  policies: {
    user: {store: "primary", ttl: 60, negativeTtl: 5}
  },
  namespace: () => process.env.APP_VERSION
})
@RootModule({shared_providers: [], providers: [UserService]})
class Application {
}
```

That is the whole setup. `@CachingConfiguration` publishes one `CacheHub` as a **shared provider**
while the graph is built, so a service in **any** module — not only the root one — resolves the same
hub.

Without a `@CachingConfiguration` the package still works: `CacheHub.fromConfig()` opens a single
in-process store, which is what a test or a single-process worker wants.

## The three decorators

| Decorator | Runs | Effect |
|---|---|---|
| `@Cached` | read path | serve the stored value on a hit, store the result on a miss |
| `@CacheWrite` | update path | store the method result, refreshing what `@Cached` reads |
| `@CacheDrop` | update path | evict by key, by tag, or the whole policy |

All three are asynchronous: **the decorated method must return a `Promise`**. A synchronous method is
refused at decoration time, because the DI executor never awaits a synchronous chain and would hand
the caller a `Promise` where the declaration promises a value — a silent lie at every call site.

```ts
@Cached("user", {key: ([id]) => id})
async find(id: string): Promise<User>          // fine

@Cached("user")
find(id: string): User { ... }                 // throws at decoration time
```

**One caching operation per method.** `@Cached` and `@CacheWrite` on the same method is refused:
every interceptor of the chain runs before the handler and the first that answers wins, so two
operations would race with no defined order.

### `@Cached`

```ts
@Cached(policy: string, options?: {
  key?: (args: any[]) => string | number | null | undefined | Array<string | number>;
  tags?: string[] | ((args: any[]) => string[]);
  ttl?: number;          // seconds, overrides the policy
  negativeTtl?: number;  // seconds a null result is remembered, overrides the policy
  jitter?: number;       // 0.2 = ±20% of the ttl
})
```

On a hit the method body does not run at all. Two concurrent calls for one missing key also run the
body once: the hub keeps a single flight per key, which is what protects the database from the burst
that follows a cache miss.

### `@CacheWrite`

```ts
@CacheWrite(policy: string, options?: {
  key?: ...;
  tags?: ...;
  ttl?: number;
  jitter?: number;
  dropOnError?: boolean; // default true
})
```

The stored value is the method's **result**, not its arguments — an update path therefore caches what
the database actually stored, including defaults and server-side timestamps.

If the method throws, the entry is evicted (`dropOnError: true`, the default) rather than left
stale. Set `dropOnError: false` when a failed write leaves the previous value valid.

### `@CacheDrop`

```ts
@CacheDrop(policy: string, options: {
  key?: (args: any[]) => string | number | Array<string | number>;
  tags?: string[] | ((args: any[]) => string[]);
  allEntries?: boolean;
  before?: boolean;      // default false
})
```

The `key` form exists for the case that made tags insufficient: `remove(id)` never sees the entity it
invalidates, so it cannot repeat the write's tags — but it can compute the same key the read
computed, from the same argument.

```ts
@Cached("user", {key: ([id]) => id, tags: ([id]) => [`user:${id}`]})
async find(id: string): Promise<User> { ... }

@CacheDrop("user", {key: ([id]) => id})
async remove(id: string): Promise<void> { ... }   // evicts exactly that entry
```

Both forms together is the common shape: the entity entry *and* the listings that contain it.

```ts
@CacheDrop("user", {key: ([user]) => user.id, tags: () => ["users:list"]})
async update(user: User): Promise<User> { ... }
```

There is **no implicit flush**. `@CacheDrop("user")` without `key`, `tags` or `allEntries` throws at
decoration time, because a forgotten option must not wipe a policy.

`before: true` evicts before the method runs, for a delete that must not leave a readable entry
behind if it fails half way.

## Keys

A key is built by one function for all three decorators:

```
<namespace>:cache:{<policy>}:<policy>[:<prefix>]:v<generation>:<suffix>
```

The `{policy}` segment is a **Redis Cluster hash tag**: the value, its reverse index and the policy
generation all live in one slot, and every multi-key command this package issues addresses keys of a
single policy — so no command ever answers `CROSSSLOT`, a failure that only appears on a cluster.

Tag *set* keys are the exception, and deliberately so: a set is addressed by tag
(`{user:42}:__tags`), not by policy, because a tag is what a write names and a write does not know
which entries will join it later. Sets are only ever read with `SMEMBERS` and removed one key at a
time, so they never take part in a multi-key command.

The read and the drop **must** produce the same bytes, so there is no second implementation to drift.
A drop that misses is the worst failure a cache can have: it succeeds silently and leaves a stale
value behind.

`key` receives the arguments of the call:

```ts
@Cached("user", {key: ([id]) => id})                    // one argument
@Cached("user", {key: ([tenant, id]) => `${tenant}:${id}`})
@Cached("user", {key: ([filter]) => filter.slug})        // an object argument
```

Returning `undefined` or `null` **skips** the operation: the method runs, nothing is cached and
nothing is evicted. That is how a conditional key is written:

```ts
@Cached("user", {key: ([id]) => id ?? undefined})   // no id, no cache
```

Without a `key` function the arguments are encoded in order, which is enough for a single-argument
lookup. A number and a string that looks like it are kept apart: `1` and `"1"` are different entries.

### Namespace

```ts
@CachingConfiguration({namespace: () => process.env.APP_VERSION})
```

The namespace is read once per boot and prefixes every key. Changing it on a deploy makes the entire
previous cache unreachable without deleting a single key — the safest invalidation there is, and the
one thing a `SCAN` cannot give you on a large deployment.

## Tags

A key identifies one entry. A tag identifies a set, and the sets that need invalidating usually cannot
be derived from the arguments of the method that changes the data.

```ts
@Cached("user", {key: ([page]) => `list:${page}`, tags: () => ["users:list"]})
async list(page: number): Promise<Page> { ... }        // list:1 … list:N, N unknown

@CacheWrite("user", {
  key: ([user]) => user.id,
  tags: ([user]) => [`user:${user.id}`, "users:list", `tenant:${user.tenantId}`]
})
async save(user: User): Promise<User> { ... }
```

One `save` invalidates the entity entry, every list page that exists and the tenant's aggregate,
without knowing how many pages there are.

| Mechanism | Reach | Cost to drop | When |
|---|---|---|---|
| `key` | one entry | one `UNLINK` | the set is computable from the arguments |
| `tags` | any set the writes registered | `SMEMBERS` + pipelined `UNLINK` | the set is not enumerable — pagination, aggregates, cross-entity views |
| `allEntries` | the whole policy | one `INCR`, O(1) | bulk import, schema change |

Use `key` by default, `tags` only where the set cannot be computed, `allEntries` only for bulk work.
Every tag on a write is one extra `SADD`, and every tag set is one `SET` that has to be maintained.

Tag sets are versioned by generation: dropping a policy bumps the generation, so the previous
generation's sets become unreachable instead of accumulating dead members forever.

## Policies and stores

```ts
@CachingConfiguration({
  stores: {
    primary: {type: "redis", url: process.env.REDIS_URL},
    local: {type: "memory"}
  },
  defaultStore: "primary",
  policies: {
    user: {store: "primary", ttl: 60, negativeTtl: 5},
    feed: {store: "primary", ttl: 30, jitter: 0.2},
    config: {store: "local", ttl: 300, prefix: "settings"}
  }
})
```

| Option | Default | Meaning |
|---|---|---|
| `store` | `defaultStore` | which store the policy uses |
| `ttl` | `60` | seconds |
| `jitter` | `0` | fraction of the ttl used as random spread |
| `negativeTtl` | `0` | seconds a `null` result is remembered, `0` disables it |
| `prefix` | none | extra key segment, for one policy shared by several methods |

A decorator naming a policy the configuration does not declare fails on first use with the policy
name — a typo does not silently fall back to the defaults.

## Redis

The package defines a seam, not a client:

```ts
import {createClient} from "redis";
import {CacheHub, RedisCacheStore, CachingConfiguration} from "@typeix/resty-caching";

const client = createClient({url: process.env.REDIS_URL});
await client.connect();

@CachingConfiguration({
  stores: {primary: {store: new RedisCacheStore(client)}}
})
@RootModule({shared_providers: [], providers: [UserService]})
class Application {
}
```

`RedisCacheStore` accepts anything shaped like `RedisClientLike` — `ioredis`, the official `redis` v5
client or a double in a test — so no adapter class is needed.

What the store does for Redis specifically:

- **`UNLINK`, never `DEL`.** Freeing a large value runs on a background thread instead of blocking the
  server that is answering every other request. `DEL` is the fallback for a client without `UNLINK`.
- **Generations instead of enumeration.** `allEntries` is one `INCR`; no `KEYS` or `SCAN` ever runs on
  a request path.
- **Base64 payloads.** A `Buffer` round-trips through every client and every cluster proxy unchanged.
- **A one-byte payload header.** Format generation plus flags, so the wire format can change without
  flushing a production cache. An entry of another generation is refused by name, not read as garbage.
- **Compression above a threshold** (`compressOver`, default 4096 bytes), off for small values where
  deflate costs more than it saves.
- **TTL jitter** so a batch of keys written together does not expire in the same millisecond and
  stampede the source of truth at once.

## Failure behaviour

`failOpen` defaults to **`true`**: an unreachable store serves the uncached value and counts the
error. A cache that fails a request has become a second point of failure for a service that was
working without it.

```ts
@CachingConfiguration({failOpen: false})   // opt into failing the request instead
```

Per operation:

| Situation | Behaviour |
|---|---|
| the store is unreachable | `failOpen` decides: serve uncached, or fail |
| a write path throws | the entry is evicted, unless `dropOnError: false` |
| a `@CacheDrop` throws, `failOpen` on | counted, the method's result is returned |
| a `@CacheDrop` throws, `failOpen` off | the drop error escapes and the method's result is lost |
| a single flight outlives `lockTimeout` | the waiter produces the value itself and counts an error |
| `key()` returns `undefined` | the operation is skipped, never `…:undefined` as a key |
| the method returns `undefined` | not cached, because the executor would run the method again |
| a `null` result | cached for `negativeTtl` seconds when that is set |
| a corrupt entry | counted as an error and treated as a miss |

## Boot errors

Every mistake worth catching fails at class definition or at the first use, never silently:

| Declaration | Error |
|---|---|
| `@Cached` on a synchronous method | `needs a Promise-returning method` |
| `@Cached` on a getter or a field | `is not a method` |
| two caching decorators on one method | `one caching operation per method` |
| `@CacheDrop` with no `key`, `tags` or `allEntries` | `needs one of key, tags or allEntries` |
| a policy naming an undeclared store | `names store "…", which is not declared` |
| an undeclared `defaultStore` | `defaultStore "…" is not declared` |
| a negative or non-finite `ttl` | `expected a positive number of seconds` |
| a `jitter` outside `[0, 1)` | `expected [0, 1)` |
| a `redis` store declared without a client | `does not open connections` |
| a decorator naming an undeclared policy | `is not declared in @CachingConfiguration.policies` |
| a key longer than `maxKeyLength` | `shorten the key function of this policy` |

## Telemetry

When a telemetry provider is published under the `TELEMETRY` token on the shared injector, each
caching interceptor runs inside a child span of the active request, message, job or RPC span:

| Span | Attributes |
|---|---|
| `cache.read <policy>` | `cache.policy`, `cache.operation: "read"`, `cache.operation.method`, `cache.hit`, and `cache.negative: true` for a remembered `null` |
| `cache.write <policy>` | `cache.policy`, `cache.operation: "write"`, `cache.operation.method`, `cache.written: true` when a value was stored |
| `cache.drop <policy>` | `cache.policy`, `cache.operation: "drop"`, `cache.operation.method`, `cache.before` |

Telemetry is optional: without a provider no span is created, a throwing span setter never changes
the cached value or masks an error, and the span always ends. The parent span comes from
`@typeix/router`'s `runInTelemetrySpan`, so a cached call inside an HTTP route, a gRPC call, a Kafka
record or a BullMQ job nests in that operation's trace.

## Statistics

```ts
@Inject() private readonly hub: CacheHub;

report(): object {
  return this.hub.stats();   // {hits, misses, writes, drops, errors}
}
```

`hits` counts a served entry **and** a remembered `null`, because both spare the source of truth.
`errors` counts the operations `failOpen` swallowed and the single flights a caller gave up on, so a
silently degraded cache is still visible.

## Reference

### `CachingConfiguration(config)`

| Option | Default | Meaning |
|---|---|---|
| `stores` | one memory store | named store definitions |
| `policies` | none | named policies |
| `defaultStore` | the first store | store a policy uses when it names none |
| `namespace` | `"app"` | key prefix, a function is called once per boot |
| `failOpen` | `true` | serve uncached when the store is unreachable |
| `lockTimeout` | `5000` | milliseconds a single flight may wait |
| `compressOver` | `4096` | byte threshold for compression, `0` disables |
| `maxKeyLength` | `512` | characters, a longer key is refused |

`mergeCachingConfiguration(declared, explicit)` merges an explicit object over a declaration per key,
`stores` and `policies` one level deep.

### `CacheStore`

The seam, if you write a backend of your own:

```ts
interface CacheStore {
  readonly kind: string;
  get(key: string): Promise<Buffer | undefined>;
  set(key: string, payload: Buffer, ttlMs: number): Promise<void>;
  del(keys: string[]): Promise<number>;
  addTag(key: string, tags: string[], generation?: TagScope): Promise<void>;
  tagsOfKey(key: string): Promise<string[]>;
  keysOfTag(tag: string, generation?: TagScope): Promise<string[]>;
  forgetTag(tag: string, generation?: TagScope): Promise<void>;
  untag(key: string): Promise<void>;
  version(name: string): Promise<number>;
  bumpVersion(name: string): Promise<number>;
}
```

`MemoryCacheStore` and `RedisCacheStore` both implement it, and they behave identically — switching a
store changes the lifetime, not the semantics.

## Compatibility

| Requirement | Version |
|---|---|
| Node | `^26.0.0` |
| `@typeix/di` | `^9.6.3` |
| `@typeix/modules` | `^9.6.3` |
| `@typeix/router` | `^9.8.0-rc.0`, for the telemetry span contract |
| Redis | 6.2 or later for `UNLINK`; a cluster needs the same |

`@typeix/resty` is **not** a runtime dependency. Nothing in `src` outside `src/transports/` touches
HTTP: a method interceptor sees the arguments and the result of a method, never a request, which is
what lets the same decorator cache a service, a repository, a controller method, a `@GrpcController`
handler or a Kafka handler.

`@typeix/resty`, `@typeix/resty-grpc` and `@typeix/resty-kafka` are **devDependencies**, used only by
`src/transports/` to prove those three claims end to end — a real request through `fakeHttpServer`, a
real gRPC port, and a real consumer group over `MemoryBroker`. Installing the package pulls in none of
them.

Two consequences worth knowing:

- **Identity must be an argument.** A method interceptor cannot read `Authorization`, so a per-user
  entry needs the identity in the signature — `find(@CurrentIdentity() user: Identity, id: string)`
  with `key: ([user, id]) => `${user.id}:${id}``. A key that ignores the identity serves one user's
  data to the next.
- **Provide classes, not values.** A `useValue` provider is never scanned for method metadata, so a
  decorator on it is inert. Provide a repository as a class the injector constructs.

## Contributing

See the [monorepo guide](../../CONTRIBUTING.md).

## License

Typeix is [MIT licensed](../../LICENSE).

[typeix]: https://typeix.com
[di]: ../../packages/di
[modules]: ../../packages/modules
[docs]: ../../docs/README.md
[redis]: https://redis.io
[issues]: https://github.com/typeix/typeix/issues
