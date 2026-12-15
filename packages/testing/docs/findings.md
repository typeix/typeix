# Typeix verification findings

Collected on 2026-12-15 by the private `@typeix/testing` verification suite
(`packages/testing`). Each finding is pinned by a deterministic spec that asserts the current
behaviour; no production framework code was changed.

Classifications follow the task brief: **Critical** (cross-request leakage, auth bypass,
privilege escalation), **High** (broken cleanup, resource leaks, concurrency corruption),
**Medium** (incorrect provider resolution or lifecycle semantics), **Low** (non-critical
inconsistencies).

## Summary

| ID | Severity | Area | One-line summary | Pinned by |
| --- | --- | --- | --- | --- |
| M-1 | Medium | Modules / DI | A module provider injecting an imported export fails at boot | `src/unit/modules-spec.ts` |
| L-1 | Medium | DI lifecycle | A throwing `AfterConstruct` leaves the half-initialised instance bound | `src/lifecycle/lifecycle-spec.ts` |
| L-2 | Medium | DI lifecycle | `Injector.destroy()` does not cascade to children | `src/lifecycle/lifecycle-spec.ts`, `src/unit/di-spec.ts` |
| R-1 | High | Router | An unhandled handler error with no `@OnError` route answers 404 instead of 500 | `src/lifecycle/lifecycle-spec.ts` |
| S-1 | Medium | Security | An expired `Identity.expiresAt` is accepted | `src/security/security-isolation-spec.ts` |
| S-2 | High | Security | A throwing credential checker surfaces as 404 | `src/security/security-isolation-spec.ts` |
| S-3 | High | Security / GraphQL | `@Guard` on a GraphQL resolver denies even a granted identity | `src/security/graphql-security-spec.ts` |
| S-4 | Medium | GraphQL / Security | `@CurrentIdentity()` on a GraphQL resolver fails with `No provider Object` | `src/security/graphql-security-spec.ts` |
| A-1 | Low | AWS Lambda | Root barrel does not export `LambdaEvent` / `LambdaContext` | `src/transports/aws-lambda-spec.ts` |

---

## M-1 — Module provider injecting an imported export fails at boot

**Severity:** Medium (incorrect provider resolution)

**Affected package:** `@typeix/modules`

**Source:** `packages/modules/src/injector.ts` `processImportsAndExports` (`shiftLeft(providers, ...)`
at line 239 appends exported providers after the module's own providers; providers are constructed
in list order).

**Spec:** `packages/testing/src/unit/modules-spec.ts › should document that a module provider
injecting an imported exported provider fails at boot`

**Expected:** a provider declared in a module can inject a provider exported by an imported
module, just as the importing module's controllers can resolve it.

**Actual:** `@Module({imports: [ExportedModule], providers: [ConsumerService]})` where
`ConsumerService` injects `ExportedService` fails the boot with
`No provider ExportedService on class ConsumerService`.

**Impact:** forces consumers to register the dependency as a shared provider or re-declare it
locally; the error message points at the consumer rather than the ordering.

**Suggested minimal fix:** build module providers in two passes — construct and bind the
imported exports before constructing the module's own provider list (or resolve exported
providers first and pass them as an explicit `providers` list to the module provider
creation).

---

## L-1 — A throwing `AfterConstruct` leaves the half-initialised instance bound

**Severity:** Medium (incorrect lifecycle semantics)

**Affected package:** `@typeix/di`

**Source:** `packages/di/src/injector/injector.ts:143` (`this.set(provider.provide, instance)`)
runs before the `AfterConstruct` hook at line 148; the sync injector mirrors this at
`packages/di/src/injector/sync-injector.ts:248-253`.

**Spec:** `packages/testing/src/lifecycle/lifecycle-spec.ts › should leave a half-initialised
provider bound when AfterConstruct throws`

**Expected:** when `afterConstruct()` throws, `createAndResolve` rejects and the token is not
bound, so a later resolve can retry (consistent with the async factory retry behaviour).

**Actual:** `createAndResolve` rejects with the hook error, but `injector.has(Token)` is true and
`injector.get(Token)` returns the instance.

**Impact:** a failed initialisation silently becomes a usable half-initialised singleton for the
rest of the scope; cleanup in a later resolve never runs.

**Suggested minimal fix:** bind the instance only after interceptors and `afterConstruct`
complete successfully; on throw, clear the binding before rethrowing.

---

## L-2 — `Injector.destroy()` does not cascade to children

**Severity:** Medium (resource/lifecycle)

**Affected package:** `@typeix/di`

**Source:** `packages/di/src/injector/abstract-injector.ts:57` — `destroy()` detaches the
injector, clears its provider map and resets its child array, but never calls `destroy()` on
existing children and does not clear their parent reference.

**Specs:** `packages/testing/src/lifecycle/lifecycle-spec.ts › should not cascade destruction
from a parent injector to its children`; `src/unit/di-spec.ts › should keep an injector usable
after destroying one sibling child`.

**Expected:** destroying a parent scope releases every child scope beneath it.

**Actual:** after `parent.destroy()` a live child still returns its own providers, and the
child's parent link points to a cleared injector (it now throws for parent providers).

**Impact:** a scope that is forgotten by a caller stays alive with its providers retained;
if the child holds request-like state it is never released.

**Suggested minimal fix:** iterate the tracked children in `destroy()` and destroy each before
clearing the parent's state (or at least call `child.destroy()` when detaching).

---

## R-1 — Unhandled handler error without `@OnError` answers 404

**Severity:** High (error handling / observability)

**Affected package:** `@typeix/router` (and every package that reuses `Router.handleRequest`)

**Source:** `packages/router/src/router.ts:635` sets the status from `RouterError.getCode()`;
`handleRequest` re-dispatches a thrown error with the ERROR method at line 641. When the
application declares no `@OnError` route, the second `parseRequest` throws a 404 and that status
overwrites the original 500.

**Spec:** `packages/testing/src/lifecycle/lifecycle-spec.ts › should currently surface an
unhandled handler error as 404 when no OnError route exists`

**Expected:** an unhandled handler exception produces 500 (a handler-declared `RouterError`
keeps its own status).

**Actual:** the client receives 404.

**Impact:** server faults are indistinguishable from missing routes; monitoring and retries based
on 5xx will not see real failures. Also masks the same pattern in security (see S-2).

**Suggested minimal fix:** in the catch block only re-dispatch to the error route when one is
registered; otherwise write the original status (500 for non-`RouterError`) and stop.

---

## S-1 — An expired `Identity.expiresAt` is accepted

**Severity:** Medium (authentication policy)

**Affected package:** `@typeix/resty-security`

**Source:** `packages/resty-security/src/identity/model.ts:107` defines `isIdentityValid`, but
`GuardChain.resolveIdentity` (`packages/resty-security/src/guard/chain.ts:298-310`) returns the
authenticated identity without checking expiry.

**Spec:** `packages/testing/src/security/security-isolation-spec.ts › should currently accept an
identity whose expiresAt is in the past`

**Expected:** an identity with `expiresAt <= Date.now()` is treated as not authenticated
(guest → 401 on an `identified()` rule).

**Actual:** the expired identity passes and the request is served as that user (200).

**Impact:** tokens or identities with a past expiry remain valid for as long as the checker
returns them; every checker has to remember to validate expiry itself.

**Suggested minimal fix:** in `resolveIdentity`, after `authenticator.authenticate` returns a
non-null identity, return it only when `isIdentityValid(identity)` is true; otherwise fall back
to guest.

---

## S-2 — A throwing credential checker surfaces as 404

**Severity:** High (availability / observability)

**Affected package:** `@typeix/resty-security` + `@typeix/router`

**Source:** `packages/resty-security/src/guard/chain.ts:308` calls
`authenticator.authenticate(credential)` outside any catch; the exception escapes
`GuardChain.invoke`, and the router then hits R-1 and answers 404.

**Spec:** `packages/testing/src/security/security-isolation-spec.ts › should currently surface a
throwing credential checker as 404`

**Expected:** a checker backend failure answers 401 (or 500), never a successful identity.

**Actual:** the response status is 404.

**Impact:** a credential backend outage is indistinguishable from a missing route; clients may
treat it as a routing error instead of an auth failure, and neither error is logged as an auth
event.

**Suggested minimal fix:** wrap the `authenticator.authenticate` call in `try/catch` in
`resolveIdentity` (or `invoke`) and treat a throw as an authentication failure / explicit 500
consistent with the chosen policy; fixing R-1 also prevents the 404 rewrite.

---

## S-3 — `@Guard` on a GraphQL resolver denies even a granted identity

**Severity:** High (authorization correctness)

**Affected package:** `@typeix/resty-graphql` + `@typeix/resty-security`

**Source:** a resolver's injector is a child of the **module** injector
(`packages/resty-graphql/src/server/handler.ts:296` `createScope`, and
`packages/resty-graphql/src/resolvers/request-scope.ts:61` `instanceOf`). The guard chain writes
the identity onto the **HTTP request** injector
(`packages/resty-security/src/guard/chain.ts:155-163`), which the resolver injector does not see.
A method-level `@Guard` on a resolver therefore evaluates the guest identity.

**Spec:** `packages/testing/src/security/graphql-security-spec.ts › should currently deny a
guarded resolver field even for a granted identity`

**Expected:** a caller holding `ROLE_EDITOR` may query a resolver guarded with
`@Guard("inGrant('EDITOR')")`; a viewer receives `Forbidden`.

**Actual:** both viewer and editor receive `Forbidden: inGrant('EDITOR')` in the GraphQL errors
array.

**Impact:** any GraphQL field protected with `@Guard` is unusable; the reverse direction (a
guest getting through) was not observed because the guest is always denied a grant check, but
rules that allow guests would be the risk if the injector is ever shared.

**Suggested minimal fix:** have `RequestScope.injectorFor()` create its child injector under the
HTTP request injector (or copy the `IDENTITY` / `IDENTITY_CONTEXT` bindings into the resolver
injector) so method guards and `@CurrentIdentity` read the same identity as the route guard.

---

## S-4 — `@CurrentIdentity()` on a GraphQL resolver fails with `No provider Object`

**Severity:** Medium (API gap / developer experience)

**Affected package:** `@typeix/resty-graphql`

**Source:** `packages/resty-security/src/decorators/index.ts:252` implements
`@CurrentIdentity()` as `@Inject(IDENTITY)`, but the GraphQL argument binder does not handle
parameter decorators from security; it falls back to the declared design type, which for an
interface/any is `Object`. Resolver injectors also lack the identity token (S-3).

**Spec:** `packages/testing/src/security/graphql-security-spec.ts › should currently fail
@CurrentIdentity on a resolver parameter as a missing provider`

**Expected:** `me(@CurrentIdentity() who: Identity)` resolves to the request identity.

**Actual:** the field errors with `No provider Object on provider undefined`. Reading
`context.injector.get(IDENTITY)` through `@Context()` works on the HTTP request injector.

**Impact:** the documented security decorator is unusable in GraphQL resolvers; consumers must
use `@Context()` with a security-internal token.

**Suggested minimal fix:** make the GraphQL argument binder resolve parameter-token decorators
(the same way resty handlers do) and run the resolver with the request injector visible
(overlaps with S-3).

---

## A-1 — `@typeix/resty-aws-lambda` root barrel does not export the decorators

**Severity:** Low (non-critical inconsistency)

**Affected package:** `@typeix/resty-aws-lambda`

**Source:** `packages/resty-aws-lambda/src/index.ts:1` exports only `lambdaServer`,
`isGatewayProxyAuthEvent` and `isGatewayProxyEvent`. `src/decorators/lambda.ts` defines
`LambdaEvent` and `LambdaContext` but `src/decorators/` has no `index.ts` and the root barrel
does not re-export them.

**Spec:** `packages/testing/src/transports/aws-lambda-spec.ts`
(imports the decorators from `@typeix/resty-aws-lambda/dist/decorators/lambda` to compile).

**Expected:** a consumer can import `LambdaEvent` / `LambdaContext` from
`@typeix/resty-aws-lambda`, matching how the package README documents controller parameters.

**Actual:** the root import is `undefined` at runtime and fails typecheck; only deep-path imports
work.

**Impact:** documented decorators are unreachable through the public entry point; deep imports
break on packaging changes.

**Suggested minimal fix:** add `export * from "./decorators/lambda";` to
`packages/resty-aws-lambda/src/index.ts` (and/or a `decorators/index.ts`).

---

## Prioritised recommended improvements

1. **R-1** and **S-2** — both turn server/security failures into 404s; fixing the router error
   re-dispatch resolves both and improves every transport.
2. **S-3** and **S-4** — authorized GraphQL resolvers and the identity decorator are currently
   unusable; fix the resolver injector wiring first (S-3), then the argument binder (S-4).
3. **S-1** — enforce `isIdentityValid` in the guard chain.
4. **L-1** and **L-2** — scope lifecycle correctness in the DI injector.
5. **M-1** — module provider/export ordering.
6. **A-1** — export the Lambda decorators.

## Coverage notes and limitations

- No Critical findings were confirmed (no cross-request leakage, no authentication bypass, no
  privilege escalation observed).
- No production code was modified to make a test pass; findings are recorded as current
  behaviour in specs.
- Typeix does not expose a provider destroy hook or request cancellation callback; lifecycle
  verification covers scope destruction, not per-provider destructors.
- Some advanced transport lifecycle cases listed in the brief (gRPC call cancellation,
  streaming RPC cancellation, Socket.IO reconnection, BullMQ job cancellation) are not implemented
  in this suite because those APIs are not exposed or not required by the documented Typeix
  contract; they remain open follow-ups.
