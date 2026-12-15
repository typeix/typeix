/* eslint-disable no-console */
"use strict";

require("reflect-metadata");
const {Agent, createServer, request: httpRequest} = require("http");
const {Injector, Injectable, Inject} = require("@typeix/di");
const {Controller, GET, RootModule, pipeServer} = require("@typeix/resty");

function gcNow() {
  if (typeof global.gc === "function") {
    global.gc();
    global.gc();
  }
}

function mb(value) {
  return Number((value / (1024 * 1024)).toFixed(2));
}

function snapshot() {
  const usage = process.memoryUsage();
  return {heapUsed: mb(usage.heapUsed), rss: mb(usage.rss), external: mb(usage.external)};
}

class Parent {
}

class Child {
}

Injectable()(Parent);
Injectable()(Child);
Inject(Parent)(Child.prototype, "parent");

const loops = Number(process.env.MEMORY_LOOPS ?? 20000);
const batches = Number(process.env.MEMORY_BATCHES ?? 5);
const baseline = snapshot();
console.log("memory-stress: baseline", JSON.stringify(baseline));

for (let batch = 0; batch < batches; batch += 1) {
  for (let index = 0; index < loops; index += 1) {
    const parent = new Injector();
    parent.set("parent", {index});
    const child = new Injector(parent);
    parent.addChild(child);
    child.set("child", {index});
    const resolved = child.get("child");
    if (resolved === undefined) {
      throw new Error("child resolution failed");
    }
    child.destroy();
    parent.destroy();
  }
  gcNow();
  console.log(`memory-stress: batch ${batch + 1}/${batches}`, JSON.stringify(snapshot()));
}

let maxChildren = 0;
const parent = new Injector();
parent.addChild(new Injector(parent));
for (let index = 0; index < loops; index += 1) {
  const children = [new Injector(parent), new Injector(parent)];
  for (const child of children) {
    parent.addChild(child);
    child.set("value", index);
  }
  maxChildren = Math.max(maxChildren, parent.getChildren().length);
  for (const child of children) {
    child.destroy();
  }
  if (parent.getChildren().length !== 1) {
    throw new Error(`children leaked: ${parent.getChildren().length}`);
  }
}
parent.destroy();
console.log("memory-stress: max live children", maxChildren);

gcNow();
const final = snapshot();
const heapGrowth = final.heapUsed - baseline.heapUsed;
const rssGrowth = final.rss - baseline.rss;
console.log("memory-stress: final", JSON.stringify({baseline, final, heapGrowthMb: heapGrowth, rssGrowthMb: rssGrowth}));

if (parent.getChildren().length !== 0) {
  throw new Error("parent still tracks children after destroy");
}
if (heapGrowth > 100) {
  throw new Error(`heap grew by ${heapGrowth} MB after ${loops * batches} injector cycles`);
}

/** 100,000 sequential real HTTP requests through a listening server, the report's request workload. */
async function requestStress() {
  const requestCount = Number(process.env.MEMORY_REQUESTS ?? 100000);
  class RequestState {
    id = "";
  }

  class PingController {
    ping() {
      return {ok: true, instance: this.state};
    }
  }

  Injectable()(RequestState);
  Controller({path: "/stress", providers: [RequestState]})(PingController);
  GET("/ping")(PingController.prototype, "ping", Object.getOwnPropertyDescriptor(PingController.prototype, "ping"));
  class StressApp {
  }

  RootModule({shared_providers: [], controllers: [PingController]})(StressApp);

  const server = createServer();
  await pipeServer(server, StressApp);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const agent = new Agent({keepAlive: true, maxSockets: 1});
  const sendOnce = () => new Promise((resolve, reject) => {
    const req = httpRequest({host: "127.0.0.1", port, path: "/stress/ping", method: "GET", agent}, res => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.end();
  });

  gcNow();
  const requestBaseline = snapshot();
  const start = Date.now();
  const progress = 20000;
  for (let index = 0; index < requestCount; index += 1) {
    const status = await sendOnce();
    if (status !== 200) {
      throw new Error(`request ${index} answered ${status}`);
    }
    if ((index + 1) % progress === 0) {
      console.log(
        `memory-stress: requests ${index + 1}/${requestCount}`,
        JSON.stringify({...snapshot(), elapsedMs: Date.now() - start})
      );
    }
  }
  agent.destroy();
  await new Promise(resolve => server.close(() => resolve()));
  gcNow();
  const requestFinal = snapshot();
  const requestHeapGrowth = requestFinal.heapUsed - requestBaseline.heapUsed;
  const requestRssGrowth = requestFinal.rss - requestBaseline.rss;
  console.log("memory-stress: requests final", JSON.stringify({
    baseline: requestBaseline,
    final: requestFinal,
    heapGrowthMb: requestHeapGrowth,
    rssGrowthMb: requestRssGrowth,
    elapsedMs: Date.now() - start
  }));
  if (requestHeapGrowth > 100) {
    throw new Error(`heap grew by ${requestHeapGrowth} MB after ${requestCount} sequential requests`);
  }
}

requestStress().then(() => {
  console.log("memory-stress: PASS");
}).catch(error => {
  console.error("memory-stress: FAIL", error);
  process.exit(1);
});
