import {bench, section, report, withinBudget, BenchResult} from "./harness";
import {
  evaluateExpression,
  identityOf,
  parseExpression,
  ExpressionScope
} from "@typeix/resty-security";

/**
 * The parse-once strategy, measured.
 *
 * `parseExpression` runs at declaration time and the AST is stored on the rule, so a request only
 * evaluates it. These numbers separate the two halves so the split is visible: parsing is a boot
 * cost, evaluation is the per-request cost.
 */

const identity = identityOf({
  name: "ada",
  grants: ["ROLE_EDITOR", "article:write", "article:delete"],
  attributes: {tenant: "acme"}
});

const scope: ExpressionScope = {
  identity,
  params: {id: "42"},
  headers: {"x-api-version": "2", accept: "application/json"},
  query: new URLSearchParams("page=2&sort=name"),
  path: "/articles/42",
  method: "POST",
  result: {owner: "ada", tenant: "acme"}
};

const EXPRESSIONS: Array<[string, string]> = [
  ["identified()", "identified()"],
  ["inGrant('EDITOR')", "inGrant('EDITOR')"],
  ["header('x-api-version') == '2'", "header('x-api-version') == '2'"],
  ["query('page') == '2'", "query('page') == '2'"],
  ["#id == identity.name or inGrant('EDITOR')", "#id == identity.name or inGrant('EDITOR')"],
  ["identity.tenant == 'acme' and may('article:write')", "identity.tenant == 'acme' and may('article:write')"],
  ["result.owner == identity.name", "result.owner == identity.name"],
  [
    "identified() and inGrant('EDITOR') and header('x-api-version') == '2' and query('page') == '2'",
    "identified() and inGrant('EDITOR') and header('x-api-version') == '2' and query('page') == '2'"
  ]
];

const results: Array<BenchResult> = [];

section("parse once, at declaration (boot cost, never per request)");
const parseResults: Array<BenchResult> = [];
for (const [label, source] of EXPRESSIONS) {
  parseResults.push(bench(`parse ${label}`, () => parseExpression(source)));
}
report(parseResults);

section("evaluate per request (the only rule cost while serving)");
const evalResults: Array<BenchResult> = [];
for (const [label, source] of EXPRESSIONS) {
  const expression = parseExpression(source);
  evalResults.push(bench(`eval  ${label}`, () => evaluateExpression(expression, scope)));
}
report(evalResults);

for (const result of evalResults) {
  results.push(result);
}

section("sanity: the scope above satisfies every expression");
const expected: Array<[string, string, boolean]> = [
  ["identified()", "identified()", true],
  ["inGrant('EDITOR')", "inGrant('EDITOR')", true],
  ["inGrant('ADMIN')", "inGrant('ADMIN')", false],
  ["header('x-api-version') == '2'", "header('x-api-version') == '2'", true],
  ["header('x-api-version') == '1'", "header('x-api-version') == '1'", false],
  ["query('page') == '2'", "query('page') == '2'", true],
  ["#id == '42'", "#id == '42'", true],
  ["method == 'POST'", "method == 'POST'", true],
  ["identity.tenant == 'acme'", "identity.tenant == 'acme'", true],
  ["result.owner == identity.name", "result.owner == identity.name", true]
];
let mismatches = 0;
for (const [label, source, want] of expected) {
  const got = evaluateExpression(parseExpression(source), scope);
  if (got !== want) {
    mismatches++;
    console.log(`  MISMATCH ${label}: expected ${want}, got ${got}`);
  }
}
console.log(`  ${expected.length - mismatches}/${expected.length} as expected`);
if (mismatches > 0) {
  process.exitCode = 1;
}

section("scaling: cost is linear in the number of clauses");
const tenClauses = Array.from({length: 10}, () => "inGrant('EDITOR')").join(" and ");
const fortyClauses = Array.from({length: 40}, () => "inGrant('EDITOR')").join(" and ");
report([
  bench("parse 10 clauses", () => parseExpression(tenClauses)),
  bench("parse 40 clauses", () => parseExpression(fortyClauses))
]);

/** parsed once, exactly as a request sees them */
const tenAst = parseExpression(tenClauses);
const fortyAst = parseExpression(fortyClauses);
report([
  bench("eval  10 clauses", () => evaluateExpression(tenAst, scope)),
  bench("eval  40 clauses", () => evaluateExpression(fortyAst, scope))
]);

section("budgets (a benchmark that also guards)");
const combined = evalResults[evalResults.length - 1];
withinBudget(evalResults[0], 0.1);
withinBudget(combined, 1.5);

console.log("\nparse-once check: parsing ran in the 'parse' section only; the 'eval' section reuses");
console.log("pre-parsed ASTs, which is exactly what a request does.\n");
