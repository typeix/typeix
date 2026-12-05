import {bench, benchAsync, section, report, withinBudget} from "./harness";
import {Injector} from "@typeix/di";
import {IncomingMessage, ServerResponse} from "http";
import {
  DefaultAuthenticator,
  GuardChain,
  TokenChecker,
  buildGuards,
  identityOf,
  matchesRoute,
  routeMatcher
} from "@typeix/resty-security";

/**
 * The pieces a request actually touches: matcher, rule list, and the full guard chain.
 */

const identity = identityOf({
  name: "ada",
  grants: ["ROLE_EDITOR", "article:write"],
  attributes: {tenant: "acme"}
});

section("route matcher (pure pattern work)");
report([
  bench("exact      /health", () => matchesRoute(routeMatcher("/health"), "/health", "GET")),
  bench("prefix     /docs/**", () => matchesRoute(routeMatcher("/docs/**"), "/docs/openapi.json", "GET")),
  bench("param      /users/<id>", () => matchesRoute(routeMatcher("/users/<id>"), "/users/42", "GET")),
  bench("method miss           ", () => matchesRoute(routeMatcher("/articles", ["POST"]), "/articles", "GET")),
  bench("docs tree (5 patterns)", () => matchesRoute(
    routeMatcher(["/health", "/docs/**", "/users/<id>", "/articles", "/openapi.json"]),
    "/docs/openapi.json",
    "GET"
  ))
]);

section("rule lookup as the rule count grows (first match wins)");
const lookupResults = [];
for (const size of [5, 25, 100, 400]) {
  const guards = buildGuards(builder => {
    for (let index = 0; index < size; index++) {
      builder.match(`/route${index}/**`, "inGrant('EDITOR')");
    }
    builder.anyRequest("identified()");
  });
  /** an unmatched path is the worst case: every route rule is scanned before the fallback */
  lookupResults.push(bench(`${String(size).padStart(4)} rules, unmatched path`, () => {
    guards.allows({path: "/nowhere", method: "GET"}, identity);
  }, {iterations: 20000}));
}
report(lookupResults);

section("lookup scaling: the scan dominates the decision");
const perRule = lookupResults.map(item => {
  const size = Number(item.name.trim().split(" ")[0]);
  return {size, usPerRule: item.median / size};
});
for (const item of perRule) {
  console.log(`  ${String(item.size).padStart(4)} rules -> ${item.usPerRule.toFixed(4)} µs per rule scanned`);
}
const first = perRule[0];
const last = perRule[perRule.length - 1];
console.log(
  `  ${(last.size / first.size).toFixed(0)}x the rules costs ${(last.usPerRule / first.usPerRule).toFixed(2)}x per rule ` +
  "-> linear, as a first-match-wins list must be"
);
console.log("  the rule list is scanned in order, so an unmatched path pays for every rule before the fallback");

section("full decision: allows() including rule evaluation");
const small = buildGuards(builder => builder
  .match("/health", "allow()")
  .match("/docs/**", "inGrant('DEVELOPER')")
  .match("/articles", "may('article:write')", ["POST"])
  .anyRequest("identified()"));

report([
  bench("first rule wins  /health", () => small.allows({path: "/health", method: "GET"}, identity)),
  bench("match + evaluate /docs/**", () => small.allows({path: "/docs/a/b", method: "GET"}, identity)),
  bench("fallback         /other", () => small.allows({path: "/other", method: "GET"}, identity))
]);

const authenticator = new DefaultAuthenticator()
  .add(new TokenChecker(token => token === "good" ? identity : null));

const chain = new GuardChain({
  guards: buildGuards(builder => builder
    .match("/health", "allow()")
    .match("/articles/<id>", "inGrant('EDITOR') or #id == '1'")
    .anyRequest("identified()")),
  authenticator
});

/**
 * A chain request shaped like the one `createRouteHandler` builds: a real injector holding the
 * request and response, plus the resolved route.
 */
function chainRequest(headers: Record<string, any>, path: string, method = "GET", params: any = {}): any {
  const injector = new Injector();
  const request: any = {headers, url: path, method};
  const response: any = {statusCode: 200, setHeader: () => undefined};
  injector.set(IncomingMessage, request);
  injector.set(ServerResponse, response);
  return {
    injector,
    handler: () => ({ok: true}),
    route: {path, method, params, headers, url: {pathname: path}}
  };
}

(async () => {
  section("guard chain: credential resolution + decision");
  const withToken = chainRequest({authorization: "Bearer good"}, "/articles/42");
  const withoutToken = chainRequest({}, "/health");

  const allowed = await benchAsync("bearer token, allowed", () => chain.invoke(withToken), {iterations: 2000});
  const open = await benchAsync("no token, open route ", () => chain.invoke(withoutToken), {iterations: 2000});
  report([allowed, open]);

  section("denial path (cheapest possible exit)");
  const denied = chainRequest({}, "/articles/42");
  const rejected = await benchAsync("no token, denied     ", () => chain.invoke(denied), {iterations: 2000});
  report([rejected]);

  section("budgets (a benchmark that also guards)");
  withinBudget(allowed, 5);
  withinBudget(open, 5);
  withinBudget(rejected, 5);
  withinBudget(lookupResults[2], 5);
})();
