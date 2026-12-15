/* eslint-disable no-console */
"use strict";

require("reflect-metadata");
const {performance, PerformanceObserver} = require("perf_hooks");
const {createServer, request: httpRequest} = require("http");
const {Injector, Injectable, Inject} = require("@typeix/di");
const {
  createClassDecorator,
  createPropertyDecorator,
  getAllMetadataForTarget,
  clearMetadataCache
} = require("@typeix/metadata");
const {Controller, GET, Module, RootModule, pipeServer} = require("@typeix/resty");
const {Query, Resolver, pipeGraphQL} = require("@typeix/resty-graphql");

function percentile(sorted, value) {
  if (sorted.length === 0) {
    return 0;
  }
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(value * sorted.length) - 1));
  return sorted[index];
}

async function bench(name, iterations, warmup, fn) {
  for (let index = 0; index < warmup; index += 1) {
    await fn(index);
  }
  const timings = [];
  const startHeap = process.memoryUsage().heapUsed;
  const start = performance.now();
  for (let index = 0; index < iterations; index += 1) {
    const opStart = performance.now();
    await fn(index);
    timings.push(performance.now() - opStart);
  }
  const elapsedMs = performance.now() - start;
  timings.sort((a, b) => a - b);
  const heapDelta = process.memoryUsage().heapUsed - startHeap;
  return {
    name,
    iterations,
    opsPerSec: Number((iterations / (elapsedMs / 1000)).toFixed(0)),
    p50Ms: Number(percentile(timings, 0.5).toFixed(5)),
    p95Ms: Number(percentile(timings, 0.95).toFixed(5)),
    p99Ms: Number(percentile(timings, 0.99).toFixed(5)),
    heapDeltaMb: Number((heapDelta / (1024 * 1024)).toFixed(2))
  };
}

class Leaf {
}

class Nested {
}

class Singleton {
}

Injectable()(Leaf);
Injectable()(Nested);
Injectable()(Singleton);
Inject(Leaf)(Nested.prototype, "leaf");

const Marker = () => createClassDecorator(Marker, {marker: true});
class Scanned {
}

Marker()(Scanned);
const PropertyMarker = () => createPropertyDecorator(PropertyMarker, {property: true});
class PropertyScanned {
}

PropertyMarker()(PropertyScanned.prototype, "value", Object.getOwnPropertyDescriptor(PropertyScanned.prototype, "value"));

class ControllerState {
  value = "";
}

class BenchController {
  echo() {
    return {ok: true};
  }
}

Injectable()(ControllerState);
Controller({path: "/bench", providers: [ControllerState]})(BenchController);
GET("/echo")(BenchController.prototype, "echo", Object.getOwnPropertyDescriptor(BenchController.prototype, "echo"));
class BenchApp {
}

RootModule({shared_providers: [], controllers: [BenchController]})(BenchApp);

async function main() {
  const rows = [];
  rows.push(await bench("injector create/destroy", 20000, 1000, () => {
    const injector = new Injector();
    injector.set("value", 1);
    injector.destroy();
  }));
  rows.push(await bench("provider registration", 20000, 1000, () => {
    const injector = new Injector(undefined, ["value"]);
    injector.set("value", 1);
  }));
  rows.push(await bench("value provider resolution", 50000, 1000, () => {
    const injector = new Injector();
    injector.set("value", {counter: 1});
    return injector.get("value");
  }));

  rows.push(await bench("nested provider resolution", 20000, 1000, async () => {
    const injector = new Injector();
    await injector.createAndResolve(
      {provide: Nested, useClass: Nested},
      [{provide: Leaf, useClass: Leaf}]
    );
    if (injector.get(Nested).leaf === undefined) {
      throw new Error("nested resolution failed");
    }
  }));

  rows.push(await bench("async provider resolution", 10000, 500, async () => {
    const injector = new Injector();
    await injector.createAndResolve({provide: "async", useFactory: async () => 42}, []);
    return injector.get("async");
  }));

  const singletonInjector = new Injector();
  await singletonInjector.createAndResolve({provide: Singleton, useClass: Singleton}, []);
  rows.push(await bench("singleton resolution", 100000, 1000, () => singletonInjector.get(Singleton)));

  rows.push(await bench("request-scoped provider resolution", 20000, 1000, async () => {
    const parent = singletonInjector;
    const child = new Injector(parent);
    parent.addChild(child);
    await child.createAndResolve(
      {provide: Nested, useClass: Nested},
      [{provide: Leaf, useClass: Leaf}]
    );
    const nested = child.get(Nested);
    child.destroy();
    return nested;
  }));

  clearMetadataCache();
  rows.push(await bench("metadata scan cold", 5000, 100, () => {
    clearMetadataCache();
    return getAllMetadataForTarget(PropertyScanned).length;
  }));
  getAllMetadataForTarget(PropertyScanned);
  rows.push(await bench("metadata cache hit", 50000, 1000, () => getAllMetadataForTarget(PropertyScanned).length));

  rows.push(await bench("controller creation", 10000, 500, async () => {
    const injector = new Injector();
    await injector.createAndResolve(
      {provide: BenchController, useClass: BenchController},
      [{provide: ControllerState, useClass: ControllerState}]
    );
    return injector.get(BenchController);
  }));

  const httpServer = createServer();
  await pipeServer(httpServer, BenchApp);
  await new Promise(resolve => httpServer.listen(0, "127.0.0.1", resolve));
  const port = httpServer.address().port;
  const agent = new (require("http").Agent)({keepAlive: true, maxSockets: 8});
  const requestOnce = path => new Promise((resolve, reject) => {
    const req = httpRequest({host: "127.0.0.1", port, path, method: "GET", agent}, res => {
      let body = "";
      res.on("data", chunk => body += chunk);
      res.on("end", () => resolve({status: res.statusCode, body}));
    });
    req.on("error", reject);
    req.end();
  });
  rows.push(await bench("full request execution (real HTTP server)", 2000, 100, async () => {
    const response = await requestOnce("/bench/echo");
    if (response.status !== 200) {
      throw new Error(`unexpected status ${response.status}`);
    }
  }));
  agent.destroy();
  await new Promise(resolve => httpServer.close(() => resolve()));

  /** GraphQL resolver execution measured the same way: a real HTTP server plus pipeGraphQL. */
  class BenchResolver {
    hello() {
      return "world";
    }
  }

  Resolver()(BenchResolver);
  Query(() => String)(BenchResolver.prototype, "hello", Object.getOwnPropertyDescriptor(BenchResolver.prototype, "hello"));
  class BenchGraphQLModule {
  }

  Module({providers: [BenchResolver], controllers: []})(BenchGraphQLModule);
  class BenchGraphQLApp {
  }

  RootModule({shared_providers: [], controllers: [], imports: [BenchGraphQLModule]})(BenchGraphQLApp);

  const gqlServer = createServer();
  await pipeServer(gqlServer, BenchGraphQLApp);
  await pipeGraphQL(gqlServer, BenchGraphQLApp, {path: "/graphql"});
  await new Promise(resolve => gqlServer.listen(0, "127.0.0.1", resolve));
  const gqlPort = gqlServer.address().port;
  const gqlAgent = new (require("http").Agent)({keepAlive: true, maxSockets: 8});
  const payload = JSON.stringify({query: "{ hello }"});
  const gqlOnce = () => new Promise((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1",
      port: gqlPort,
      path: "/graphql",
      method: "POST",
      agent: gqlAgent,
      headers: {"content-type": "application/json", "content-length": Buffer.byteLength(payload)}
    }, res => {
      let body = "";
      res.on("data", chunk => body += chunk);
      res.on("end", () => resolve({status: res.statusCode, body}));
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
  rows.push(await bench("GraphQL resolver execution (real HTTP server)", 1000, 50, async () => {
    const response = await gqlOnce();
    if (response.status !== 200 || !response.body.includes("world")) {
      throw new Error(`unexpected graphql response ${response.status} ${response.body}`);
    }
  }));
  gqlAgent.destroy();
  await new Promise(resolve => gqlServer.close(() => resolve()));

  let gcCount = 0;
  let gcDuration = 0;
  let observer;
  try {
    observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        gcCount += 1;
        gcDuration += entry.duration;
      }
    });
    observer.observe({entryTypes: ["gc"]});
  } catch {
    observer = undefined;
  }
  if (typeof global.gc === "function") {
    global.gc();
  }

  const usage = process.memoryUsage();
  console.log(JSON.stringify({
    node: process.version,
    memory: {
      heapUsedMb: Number((usage.heapUsed / (1024 * 1024)).toFixed(2)),
      rssMb: Number((usage.rss / (1024 * 1024)).toFixed(2)),
      externalMb: Number((usage.external / (1024 * 1024)).toFixed(2))
    },
    gc: {events: gcCount, durationMs: Number(gcDuration.toFixed(2))},
    benchmarks: rows
  }, null, 2));
  if (observer !== undefined) {
    observer.disconnect();
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
