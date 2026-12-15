<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# @typeix/router

[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

Versions from 6.x are not compatible with prior versions, router works with http, https, http2 protocols.

# Router

Typeix Router is very fast lightweight wrapper around Node.js http, https, http2 servers, which supports dynamic
routing, regex name capturing in route definitions, error handling on each route (global, local error handlers).

Installing:
```bash
npm i @typeix/di @typeix/router --save
npm i @types/node --save-dev
```

Resolved or matched route will be delivered in route handler
```ts
interface IResolvedRoute {
  params: { [key: string]: string };
  headers: { [key: string]: any };
  url: URI;
  path: string;
  method: string;
  /** the registered IRoute instance that matched, stable across requests */
  rule?: IRoute;
  /** configured route template, e.g. "/users/<id>" */
  template?: string;
}
```
## Route matching

Routes are grouped by HTTP method and indexed in a segment-prefix trie built when the route list is
resolved. A request walks the trie to collect candidate routes, merges them in registration order and
runs the existing `RouteParser` regex on each candidate, so **first match wins** and regex/catch-all
templates behave exactly as before. A custom `IRoute` and rules without a method stay in the
always-checked list.

The index only narrows candidates; it never decides a match. `RouteRule#parseRequest` checks the HTTP
method before running its pattern and uses a single regex execution per candidate
(`RouteParser#match`), instead of testing and then executing again for parameters.

`npm run bench:routing` writes the reproducible comparison to `bench/route-matching-latest.json`
(baseline and post-change JSON files are checked in beside it):

| Routes | Scenario | Before | After |
| ---: | --- | ---: | ---: |
| 401 | static route hit (matched last) | 29.92 µs | 0.70 µs |
| 401 | parameterized route hit (matched last) | 31.08 µs | 0.59 µs |
| 401 | 404 unmatched path | 33.73 µs | 1.21 µs |
| 201 | static route hit (matched last) | 14.28 µs | 0.60 µs |
| 51 | static route hit (matched last) | 3.37 µs | 0.61 µs |

Router API:
```ts
class Router {
    static parseURI(path: string, headers: { [key: string]: any; }, defaultHost?: string): URI;
    addRules(rules: Array<IRouteConfig>): void;
    addRule(Class: TRoute, config?: IRouteConfig): void;
    pipe(server: Server): Server;
    get(path: string, handler: IRouteHandler): this;
    head(path: string, handler: IRouteHandler): this;
    post(path: string, handler: IRouteHandler): this;
    put(path: string, handler: IRouteHandler): this;
    delete(path: string, handler: IRouteHandler): this;
    connect(path: string, handler: IRouteHandler): this;
    options(path: string, handler: IRouteHandler): this;
    trace(path: string, handler: IRouteHandler): this;
    patch(path: string, handler: IRouteHandler): this;
    onError(path: string, handler: IRouteHandler): this;
}
```

## Defining Routes
Creating routes can be done via REST method api or via addRules, dynamic router can be implemented via addRule
but requires implementation of custom RouteRule.

```ts
import {Router, Injector} from "@typeix/router";
import {createServer, IncomingMessage, ServerResponse} from "http";
import {readFileSync} from "fs";

const router: Router = Injector.Sync.createAndResolve(Router, []).get(Router);

router.get("/", (injector: Injector, route: IResolvedRoute) => {});
router.post("/api/users", (injector: Injector, route: IResolvedRoute) => {});
router.get("/api/users", (injector: Injector, route: IResolvedRoute) => {});
router.get("/api/users/<id:(\\d+)>", (injector: Injector, route: IResolvedRoute) => {
    return {
        id: route.params.id,
        name: "Igor"
    }
});
router.patch("/api/users/<id:(\\d+)>", async (injector: Injector, route: IResolvedRoute) => {
    const request = injector.get(IncomingMessage);
    return {
        id: route.params.id,
        name: "Igor"
    }
});
router.get("/favicon.ico", (injector: Injector, route: IResolvedRoute) => {
    const response = injector.get(ServerResponse);
    response.end(readFileSync("./public/favicon.ico"));
});
```

### Route return values

When a handler does not end the response itself, the router writes the returned value:

| Return value | Written as |
|---|---|
| plain object | `JSON.stringify(value)` with the existing status and headers |
| `Buffer` or string | sent as is |
| `undefined` | response ended with no body |
| native `Response` | its status, headers (including multiple `Set-Cookie`) and body stream |
| native `ReadableStream` | streamed body; `200` with `application/octet-stream` when no content type is set yet |

A web `Response` body is pumped with backpressure and cancelled when the client disconnects. A `Response` without a
body (`204`, `304`, ...) ends with no body. The helpers `isWebResponse`, `isWebReadableStream`, `writeWebResponse` and
`writeWebStream` are exported for use outside the router.

## Error Handling
If any errors is thrown in route handler, router will forward exception to internal route handler.
When no `onError` route matches, the response keeps the original error status: a `RouterError` uses its
own code and any other thrown error is answered as **500**. A failed error-route lookup does not
overwrite that status with a 404.
```ts
import {Router, Injector} from "@typeix/router";
import {createServer, IncomingMessage, ServerResponse} from "http";

const router: Router = Injector.Sync.createAndResolve(Router, []).get(Router);

router.get("/",  (injector: Injector, route: IResolvedRoute) => {});
router.post("/api/users",  (injector: Injector, route: IResolvedRoute) => {});
router.get("/api/users",  (injector: Injector, route: IResolvedRoute) => {});
router.get("/api/users/<id:(\\d+)>", (injector: Injector, route: IResolvedRoute) => {});
router.patch("/api/users/<id:(\\d+)>", (injector: Injector, route: IResolvedRoute) => {});

router.onError("/api/(.*)", (injector: Injector, route: IResolvedRoute) => {
    return {...route, handler: "[Function handler]", statusCode: response.statusCode};
});

router.onError("(.*)", (injector: Injector, route: IResolvedRoute) => {
    return "GLOBAL HANDLER";
});

const server = router.pipe(createServer());
server.listen(4000);
```

## Telemetry

The router has an optional, dependency-free telemetry hook. Publish an object under the `TELEMETRY` token on an
injector (normally the shared injector) with a `startSpan(name, options)` method returning a span with
`setAttribute`, `recordException`, `setStatus` and `end`:

```ts
export const TELEMETRY = "@typeix:telemetry";
export const ROUTE_INFO = "@typeix:routeInfo";
```

A server span is named `HTTP <method> <route>` and records `http.request.method`, `http.route`, `url.path`,
`http.response.status_code`, and — once the handler has published them — `typeix.controller` and `typeix.handler`.
Through `@typeix/resty` the span is opened before routing, so an unmatched route and a preflight request are covered
too; a direct `requestHandler` call keeps a route-level fallback span. A thrown handler error is recorded on the span
with an error status. When no provider is published nothing is created. All telemetry calls are wrapped so a throwing
tracer or setter never changes the response or the exception.

`runInTelemetrySpan(telemetry, name, options, fn)` runs work inside a span and publishes its context through an
`AsyncLocalStorage`, so nested spans receive the parent without `NodeTracerProvider.register()`. The span may expose
`context(): TelemetryContext`; `TelemetrySpanOptions.parent` overrides the active parent.
`currentTelemetry()` and `currentTelemetryContext()` read the active scope. The error status and `recordException`
are applied when the callback throws and the span always ends in `finally`.

`getTelemetry(injector)` and `getRouteInfo(injector)` walk the injector parent chain to read the tokens. The interface
types `Telemetry`, `TelemetryContext`, `TelemetrySpan`, `TelemetrySpanOptions` and `RouteInfo` are exported.
`@typeix/resty-observe` provides an OpenTelemetry implementation.

## Supported Servers
Router supports all implemented servers in Node.js however http2 is implemented via http2 compatibility API
`Http2ServerRequest, Http2ServerResponse
### HTTP

```ts
import {Router, Injector} from "@typeix/router";
import {createServer, IncomingMessage, ServerResponse} from "http";

const router: Router = Injector.Sync.createAndResolve(Router, []).get(Router);
router.get("/", (injector: Injector, route: IResolvedRoute) => {
    const request = injector.get(IncomingMessage);
    const response = injector.get(ServerResponse);
});

const server = router.pipe(createServer());
server.listen(4000);
```

### HTTPS

```ts
import {Router, Injector} from "@typeix/router";
import {createServer, IncomingMessage, ServerResponse} from "https";
import {readFileSync} from "fs";

const router: Router = Injector.Sync.createAndResolve(Router, []).get(Router);
router.get("/", (injector: Injector, route: IResolvedRoute) => {
    const request = injector.get(IncomingMessage);
    const response = injector.get(ServerResponse);
});

const options = {
    key: readFileSync('localhost-privkey.pem'),
    cert: readFileSync('localhost-cert.pem')
};

const server = router.pipe(createServer(options));
server.listen(4000);
```

### HTTP2

```ts
import {Router, Injector} from "@typeix/router";
import {createServer, Http2ServerRequest, Http2ServerResponse} from "http2";
import {readFileSync} from "fs";

const router: Router = Injector.Sync.createAndResolve(Router, []).get(Router);
router.get("/", (injector: Injector, route: IResolvedRoute) => {
    const request = injector.get(Http2ServerRequest);
    const response = injector.get(Http2ServerResponse);
});

const options = {
    key: readFileSync('localhost-privkey.pem'),
    cert: readFileSync('localhost-cert.pem')
};

const server = router.pipe(createServer(options));
server.listen(4000);
```

# Matching

`Router#parseRequest` walks the rules registered for the request method and returns the first match.

```ts
interface IRoute {
  // asynchronous by contract: a custom rule may resolve a route dynamically
  parseRequest(uri: URI, method: string, headers: { [key: string]: any }): Promise<IResolvedRoute>;
}

interface ICreatedRoute {
  rule: IRoute;
  injector: Injector;
  method?: string;   // from the rule config, used for the per-method index
}
```

## Order rules

- **First match wins** inside a method, by registration order. Register more specific paths before catch-alls.
- **A rule only matches its own method**, so `GET /users` and `POST /users` are independent rules that can share a path.
- **A rule added after the first request is still visible.** `addRule` invalidates the resolved list and the walk uses
  the new one.
- **A custom `IRoute` added without a config has no `method`.** That makes the router fall back to scanning every rule,
  which keeps "first match wins" exact instead of risking a skipped rule.

## Why `parseRequest` is async

The contract is deliberately asynchronous: a custom `IRoute` may resolve its route dynamically — from a database, a
config service, a feature flag — before answering. A synchronous signature would forbid that, so the router always
`await`s it, even for the built-in `RouteRule`, which does pure regex work.

The cost is contained elsewhere:

- the list of created routes is awaited **once**, not once per rule walked;
- rules are grouped per HTTP method, so a `GET` never walks `POST` rules.

Measured on Node 26 with the target route registered last (worst case):

| rules | 4 methods | all same method |
|---|---|---|
| 11 | 1.08 µs | 1.38 µs |
| 101 | 2.20 µs | 6.18 µs |
| 401 | 6.59 µs | 31.63 µs |
| 801 | 16.56 µs | 60.09 µs |

A router where every rule shares one method still pays one promise hop per rule walked; that is the price of the async
contract.

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/router
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
