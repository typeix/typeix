/* eslint-disable no-console */
"use strict";

const fs = require("fs");
const path = require("path");
const {performance} = require("perf_hooks");
const {Injector} = require("../../di/dist");
const {Router, RouteRule} = require("../dist");

const COUNTS = [50, 200, 400];
const ITERATIONS = 1000;
const SAMPLES = 5;

function micros() {
  return performance.now() * 1000;
}

async function measure(fn, iterations = ITERATIONS) {
  const warmup = Math.min(iterations, 200);
  for (let index = 0; index < warmup; index += 1) {
    await fn();
  }
  const samples = [];
  for (let sample = 0; sample < SAMPLES; sample += 1) {
    const start = micros();
    for (let index = 0; index < iterations; index += 1) {
      await fn();
    }
    samples.push((micros() - start) / iterations);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)];
  return {
    medianUs: Number(median.toFixed(3)),
    minUs: Number(samples[0].toFixed(3)),
    maxUs: Number(samples[samples.length - 1].toFixed(3)),
    opsPerSec: Math.round(1e6 / median)
  };
}

function buildRouter(routeCount, kind) {
  const router = new Router();
  for (let index = 0; index < routeCount; index += 1) {
    if (kind === "param") {
      router.addRule(RouteRule, {
        path: `/api/r${index}/items/<id>`,
        method: "GET",
        handler: () => "ok"
      });
    } else {
      router.addRule(RouteRule, {
        path: `/api/r${index}`,
        method: "GET",
        handler: () => "ok"
      });
    }
  }
  if (kind === "param") {
    router.addRule(RouteRule, {path: "/api/users/<id>", method: "GET", handler: () => "ok"});
  } else {
    router.addRule(RouteRule, {path: "/health", method: "GET", handler: () => "ok"});
  }
  return router;
}

async function run() {
  const results = {
    node: process.version,
    date: new Date().toISOString(),
    iterations: ITERATIONS,
    samples: SAMPLES,
    scenarios: []
  };
  const injector = new Injector();

  for (const count of COUNTS) {
    const staticRouter = buildRouter(count, "static");
    const paramRouter = buildRouter(count, "param");
    // warm the internal resolved-route cache once per router
    await staticRouter.parseRequest(injector, "/health", "GET", {});
    await paramRouter.parseRequest(injector, "/api/users/42", "GET", {});

    const staticHit = await measure(async () => {
      await staticRouter.parseRequest(injector, "/health", "GET", {});
    });
    const paramHit = await measure(async () => {
      await paramRouter.parseRequest(injector, "/api/users/42", "GET", {});
    });
    const notFound = await measure(async () => {
      try {
        await paramRouter.parseRequest(injector, "/nope", "GET", {});
      } catch {
        /** expected 404 */
      }
    });
    const sharedPrefixNotFound = await measure(async () => {
      try {
        await paramRouter.parseRequest(injector, "/api/nope/x", "GET", {});
      } catch {
        /** expected 404 */
      }
    });
    const methodMiss = await measure(async () => {
      try {
        await paramRouter.parseRequest(injector, "/api/users/42", "POST", {});
      } catch {
        /** expected 404 */
      }
    });

    results.scenarios.push({
      routes: count + 1,
      scenario: "static route hit (matched last)",
      ...staticHit
    });
    results.scenarios.push({
      routes: count + 1,
      scenario: "parameterized route hit (matched last)",
      ...paramHit
    });
    results.scenarios.push({
      routes: count + 1,
      scenario: "404 unmatched path",
      ...notFound
    });
    results.scenarios.push({
      routes: count + 1,
      scenario: "404 shared prefix path (/api/nope/x)",
      ...sharedPrefixNotFound
    });
    results.scenarios.push({
      routes: count + 1,
      scenario: "method miss on matching path (GET route, POST request)",
      ...methodMiss
    });
  }

  const out = process.argv[2];
  if (out !== undefined) {
    const target = path.resolve(out);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, JSON.stringify(results, null, 2) + "\n");
    console.log(`written ${target}`);
  }
  console.log(`node ${results.node} date ${results.date}`);
  for (const row of results.scenarios) {
    console.log(
      `${String(row.routes).padStart(4)} routes | ${row.scenario.padEnd(58)} | ` +
      `${String(row.medianUs).padStart(8)} µs | ${String(row.opsPerSec).padStart(8)} ops/sec`
    );
  }
}

run().catch(error => {
  console.error(error);
  process.exit(1);
});
