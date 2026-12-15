import {Injector} from "@typeix/di";
import {IncomingMessage, ServerResponse} from "http";
import {
  DefaultAuthenticator,
  GuardChain,
  TokenChecker,
  buildGuards,
  evaluateExpression,
  identityOf,
  matchesRoute,
  parseExpression,
  routeMatcher
} from "./index";
import {ExpressionScope} from "./expression/evaluate";

/**
 * Performance regression guards.
 *
 * These are budgets, not benchmarks: `npm run bench` in `bench/` reports exact medians, this file
 * only fails when something gets dramatically slower.
 *
 * Two rules keep it stable:
 *
 * 1. **Generous headroom.** The suite runs 15 packages in parallel under lerna, so wall clock
 *    moves by an order of magnitude. Each budget is 10-50x the measured median, which still
 *    catches an accidental O(n^2) or a parse inside a request.
 * 2. **Median of samples, never one run.** A single measurement of a sub-microsecond operation
 *    measures the garbage collector.
 *
 * Set `BENCH_STRICT=1` to apply tight budgets locally, where the machine is quiet.
 */

const STRICT = process.env.BENCH_STRICT === "1";

/**
 * Scale a budget down when running strictly, up when the default generous mode is used
 * @param tight budget used with BENCH_STRICT=1
 * @param loose budget used by default, tolerant of parallel test execution
 */
function budget(tight: number, loose: number): number {
  return STRICT ? tight : loose;
}

function nowMicroseconds(): number {
  return Number(process.hrtime.bigint()) / 1e3;
}

/**
 * Median microseconds per operation, after warmup
 * @param fn
 * @param iterations
 */
function perOperation(fn: () => void, iterations = 2000): number {
  for (let index = 0; index < 200; index++) {
    fn();
  }
  const samples: Array<number> = [];
  for (let sample = 0; sample < 5; sample++) {
    const start = nowMicroseconds();
    for (let index = 0; index < iterations; index++) {
      fn();
    }
    samples.push((nowMicroseconds() - start) / iterations);
  }
  return samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
}

async function perOperationAsync(fn: () => Promise<any>, iterations = 500): Promise<number> {
  for (let index = 0; index < 50; index++) {
    await fn();
  }
  const samples: Array<number> = [];
  for (let sample = 0; sample < 5; sample++) {
    const start = nowMicroseconds();
    for (let index = 0; index < iterations; index++) {
      await fn();
    }
    samples.push((nowMicroseconds() - start) / iterations);
  }
  return samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
}

const identity = identityOf({
  name: "ada",
  grants: ["ROLE_EDITOR", "article:write"],
  attributes: {tenant: "acme"}
});

const scope: ExpressionScope = {
  identity,
  params: {id: "42"},
  headers: {"x-api-version": "2"},
  query: new URLSearchParams("page=2"),
  path: "/articles/42",
  method: "POST",
  result: {owner: "ada"}
};

const FOUR_CLAUSES =
  "identified() and inGrant('EDITOR') and header('x-api-version') == '2' and query('page') == '2'";

describe("performance budgets", () => {

  describe("parse is a boot cost", () => {

    it("should parse a rule without being pathologically slow", () => {
      const measured = perOperation(() => parseExpression(FOUR_CLAUSES), 500);
      /** measured ~1.1 µs; the budget catches an accidental exponential walk */
      expect(measured).toBeLessThan(budget(20, 500));
    });

    /**
     * There is deliberately no "parse costs more than eval" assertion: both are single digit
     * microseconds, and on a loaded machine the two medians swap. `npm run bench` reports the ratio
     * for a human; the suite only guards budgets and structure.
     */

    it("should scale linearly, not quadratically, with clause count", () => {
      const ten = Array.from({length: 10}, () => "inGrant('EDITOR')").join(" and ");
      const forty = Array.from({length: 40}, () => "inGrant('EDITOR')").join(" and ");
      const small = perOperation(() => parseExpression(ten), 2000);
      const large = perOperation(() => parseExpression(forty), 2000);
      /**
       * 4x the clauses should be roughly 4x the work; 8x still allows noise, 16x means O(n^2).
       * Default mode widens that to 12x because the `small` sample is a couple of microseconds,
       * so a parallel lerna run can inflate it enough to push the ratio past 8.
       */
      expect(large / small).toBeLessThan(budget(8, 12));
    });
  });

  describe("evaluation is the per-request cost", () => {

    it("should evaluate a simple rule in well under a microsecond", () => {
      const ast = parseExpression("identified()");
      const measured = perOperation(() => evaluateExpression(ast, scope), 5000);
      expect(measured).toBeLessThan(budget(0.5, 20));
    });

    it("should evaluate a four clause rule within budget", () => {
      const ast = parseExpression(FOUR_CLAUSES);
      const measured = perOperation(() => evaluateExpression(ast, scope), 5000);
      expect(measured).toBeLessThan(budget(2, 30));
    });

    it("should reuse a pre-parsed AST, so repeated evaluation does not parse", () => {
      /**
       * The interesting comparison: evaluating an existing AST against nothing at all. If
       * evaluation ever started parsing, this ratio would collapse toward 1.
       */
      const ast = parseExpression(FOUR_CLAUSES);
      const parseAndEval = perOperation(() => {
        evaluateExpression(parseExpression(FOUR_CLAUSES), scope);
      }, 500);
      const evalOnly = perOperation(() => evaluateExpression(ast, scope), 500);
      expect(parseAndEval).toBeGreaterThan(evalOnly * 2);
    });
  });

  describe("routing and rule lookup", () => {

    it("should match a route within budget", () => {
      const matcher = routeMatcher(["/health", "/docs/**", "/users/<id>"]);
      const measured = perOperation(() => matchesRoute(matcher, "/docs/openapi.json", "GET"), 5000);
      expect(measured).toBeLessThan(budget(1, 20));
    });

    it("should keep the lookup scan linear as rules are added", () => {
      const build = (size: number) => buildGuards(builder => {
        for (let index = 0; index < size; index++) {
          builder.match(`/route${index}/**`, "inGrant('EDITOR')");
        }
        builder.anyRequest("identified()");
      });

      const small = build(25);
      const large = build(400);
      const request = {path: "/nowhere", method: "GET"};

      const smallCost = perOperation(() => small.allows(request, identity), 2000);
      const largeCost = perOperation(() => large.allows(request, identity), 2000);

      /** 16x the rules: linear lands near 16x, quadratic near 256x */
      expect(largeCost / smallCost).toBeLessThan(48);
    });

    it("should decide an open route within budget", () => {
      const guards = buildGuards(builder => builder
        .match("/health", "allow()")
        .anyRequest("identified()"));
      const measured = perOperation(() => guards.allows({path: "/health", method: "GET"}, identity), 5000);
      expect(measured).toBeLessThan(budget(1, 20));
    });

    it("should avoid rescanning the rule list with a route-keyed guard decision (50 rules)", () => {
      const ruleCount = 50;
      const guards = buildGuards(builder => {
        for (let index = 0; index < ruleCount; index++) {
          builder.match(`/route${index}/**`, "inGrant('EDITOR')");
        }
        builder.match("/target", "inGrant('EDITOR')");
        builder.anyRequest("identified()");
      });
      const request = {path: "/target", method: "GET"};
      const routeKey = {};
      /** warm the route cache once, so the measured path is the cached lookup */
      expect(guards.allowsForRoute(routeKey, request, identity).allowed).toBe(true);

      const linear = perOperation(() => guards.allows(request, identity), 2000);
      const keyed = perOperation(() => guards.allowsForRoute(routeKey, request, identity), 2000);
      console.log(
        `guard lookup (${ruleCount} rules): linear ${linear.toFixed(3)} µs vs route-keyed ${keyed.toFixed(3)} µs ` +
        `(${(linear / keyed).toFixed(1)}x)`
      );
      expect(keyed).toBeLessThan(linear);
      expect(keyed).toBeLessThan(budget(1, 20));
    });
  });

  describe("guard chain", () => {

    const authenticator = new DefaultAuthenticator()
      .add(new TokenChecker(token => token === "good" ? identity : null));

    const chain = new GuardChain({
      guards: buildGuards(builder => builder
        .match("/health", "allow()")
        .match("/articles/<id>", "inGrant('EDITOR')")
        .anyRequest("identified()")),
      authenticator
    });

    function request(headers: Record<string, any>, path: string): any {
      const injector = new Injector();
      injector.set(IncomingMessage, {headers, url: path, method: "GET"} as any);
      injector.set(ServerResponse, {statusCode: 200, setHeader: () => undefined} as any);
      return {
        injector,
        handler: () => ({ok: true}),
        route: {path, method: "GET", params: {}, headers, url: {pathname: path}}
      };
    }

    it("should decide an open route within budget", async () => {
      const measured = await perOperationAsync(() => chain.invoke(request({}, "/health")));
      expect(measured).toBeLessThan(budget(10, 200));
    });

    it("should decide an allowed route with a bearer token within budget", async () => {
      const withToken = request({authorization: "Bearer good"}, "/articles/42");
      const measured = await perOperationAsync(() => chain.invoke(withToken));
      expect(measured).toBeLessThan(budget(15, 250));
    });

    it("should deny without a token and not run the handler", async () => {
      const denied = request({}, "/articles/42");
      let handled = false;
      denied.handler = () => {
        handled = true;
        return {ok: true};
      };

      const result = await chain.invoke(denied);
      expect(result.statusCode).toBe(401);
      expect(handled).toBe(false);

      const measured = await perOperationAsync(() => chain.invoke(request({}, "/articles/42")));
      expect(measured).toBeLessThan(budget(10, 200));
    });
  });
});
