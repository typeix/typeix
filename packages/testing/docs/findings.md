# Typeix verification findings

Collected on 2026-12-15 by the private `@typeix/testing` verification suite
(`packages/testing`) and **fixed the same day**. Every item below is now pinned to the
corrected behaviour by a deterministic spec; no findings remain open.

Classifications follow the task brief: **Critical** (cross-request leakage, auth bypass,
privilege escalation), **High** (broken cleanup, resource leaks, concurrency corruption),
**Medium** (incorrect provider resolution or lifecycle semantics), **Low** (non-critical
inconsistencies).

## Summary

| ID | Severity | Area | Original defect | Fix | Pinned by |
| --- | --- | --- | --- | --- | --- |
| M-1 | Medium | Modules / DI | provider injecting an imported export failed at boot | bind exports before local providers | `src/unit/modules-spec.ts` |
| L-1 | Medium | DI lifecycle | throwing `AfterConstruct` left the instance bound | unbind on hook/interceptor failure | `src/lifecycle/lifecycle-spec.ts` |
| L-2 | Medium | DI lifecycle | `Injector.destroy()` did not cascade to children | destroy children recursively | `src/lifecycle/lifecycle-spec.ts` |
| R-1 | High | Router | unhandled handler error without `@OnError` answered 404 | preserve the original error status on error-route lookup failure | `src/lifecycle/lifecycle-spec.ts`, `packages/router/src/internal/global-middleware-spec.ts` |
| S-1 | Medium | Security | expired `Identity.expiresAt` accepted | validate with `isIdentityValid` in the guard chain | `src/security/security-isolation-spec.ts` |
| S-2 | High | Security | throwing credential checker surfaced as 404 | catch checker failure and treat as guest | `src/security/security-isolation-spec.ts` |
| S-3 | High | Security / GraphQL | resolver `@Guard` denied even a granted identity | resolver injector inherits request-scoped bindings | `src/security/graphql-security-spec.ts` |
| S-4 | Medium | GraphQL / Security | `@CurrentIdentity()` resolver parameter failed as `No provider Object` | argument binder resolves any token-bearing parameter decorator | `src/security/graphql-security-spec.ts` |
| A-1 | Low | AWS Lambda | root barrel lacked `LambdaEvent` / `LambdaContext` | re-export decorators from the package index | `src/transports/aws-lambda-spec.ts` |
|  |  |  |  |  |  |

No **Critical** findings were confirmed (no cross-request leakage, no authentication bypass,
no privilege escalation).

---

## M-1 — Module provider injecting an imported export failed at boot

**Severity:** Medium (incorrect provider resolution)

**Affected package:** `@typeix/modules`

**Source:** `packages/modules/src/injector.ts` and `packages/modules/src/sync-injector.ts`
(`processImportsAndExports`).

**Original defect:** exported providers were appended after the importing module's own providers,
and providers are constructed in list order, so a module provider injecting an imported export
was built before the `useValue` export binding existed and failed with
`No provider ExportedService on class ConsumerService`.

**Fix:** exported bindings are collected separately (deduped, first export wins) and placed before
the module's own providers with `shiftRight`; an export whose token the module declares itself is
still dropped so the local declaration wins.

**Spec:** `packages/testing/src/unit/modules-spec.ts › should let a module provider inject a
provider exported by an imported module`.

---

## L-1 — A throwing `AfterConstruct` left the half-initialised instance bound

**Severity:** Medium (incorrect lifecycle semantics)

**Affected package:** `@typeix/di`

**Source:** `packages/di/src/injector/injector.ts`, `packages/di/src/injector/sync-injector.ts`
(`createInstance`).

**Original defect:** `this.set(provider.provide, instance)` ran before interceptor creation and
`afterConstruct`, so a rejected initialisation left a usable half-built instance bound; a later
`get()` returned it instead of retrying or failing.

**Fix:** the binding is still made before interceptors (they resolve the instance from the
injector) but wrapped in try/catch: on any failure `this.delete(provider.provide)` removes the
binding before the error is rethrown.

**Spec:** `packages/testing/src/lifecycle/lifecycle-spec.ts › should not leave a half-initialised
provider bound when AfterConstruct throws`.

---

## L-2 — `Injector.destroy()` did not cascade to children

**Severity:** Medium (resource/lifecycle)

**Affected package:** `@typeix/di`

**Source:** `packages/di/src/injector/abstract-injector.ts` (`destroy`).

**Original defect:** `destroy()` cleared its own provider map and child list but never destroyed
children; a child outlived its parent with a dangling parent reference and retained providers.

**Fix:** `destroy()` destroys a snapshot of its tracked children before detaching itself and
clearing its maps. The recursive `destroy()` method is now part of the internal `InjectorImpl`
contract.

**Spec:** `packages/testing/src/lifecycle/lifecycle-spec.ts › should cascade destruction from a
parent injector to its children` (also exercised by the child-injector stress suite).

---

## R-1 — Unhandled handler error without `@OnError` answered 404

**Severity:** High (error handling / observability)

**Affected package:** `@typeix/router` (and every package that reuses `Router.handleRequest`)

**Source:** `packages/router/src/router.ts` (`handleRequest` catch block).

**Original defect:** a handler exception was re-dispatched with the `ERROR` method; when no
`@OnError` route matched, the second `parseRequest` threw its own 404 which overwrote the status,
so application exceptions surfaced as 404 instead of 500.

**Fix:** a failed error-route lookup (`Router.parseRequest:` RouterError during error handling)
no longer overwrites `response.statusCode`; the original error's status (`error.getCode()`, 500
for a plain exception, a `RouterError`'s own code otherwise) is used.

**Specs:** `packages/testing/src/lifecycle/lifecycle-spec.ts › should surface an unhandled
handler error as 500 when no OnError route exists`;
`packages/router/src/internal/global-middleware-spec.ts › should expose the handler error to the
middleware`.

---

## S-1 — An expired `Identity.expiresAt` was accepted

**Severity:** Medium (authentication policy)

**Affected package:** `@typeix/resty-security`

**Source:** `packages/resty-security/src/guard/chain.ts` (`resolveIdentity`).

**Original defect:** `isIdentityValid` existed but the guard chain returned an authenticated
identity without checking expiry.

**Fix:** `resolveIdentity` accepts an identity only when `isIdentityValid(identity)` is true;
an expired or unauthenticated identity falls back to the guest identity.

**Spec:** `packages/testing/src/security/security-isolation-spec.ts › should reject an identity
whose expiresAt is in the past`.

---

## S-2 — A throwing credential checker surfaced as 404

**Severity:** High (availability / observability)

**Affected package:** `@typeix/resty-security`

**Source:** `packages/resty-security/src/guard/chain.ts` (`resolveIdentity`).

**Original defect:** `authenticator.authenticate(credential)` was called without a catch; the
exception escaped `GuardChain.invoke` and, through R-1, surfaced as 404.

**Fix:** checker exceptions are caught in `resolveIdentity` and treated as a non-authenticated
result (guest identity), so an `identified()` rule answers 401; R-1 independently prevents the
404 rewrite.

**Spec:** `packages/testing/src/security/security-isolation-spec.ts › should answer 401 when a
credential checker throws`.

---

## S-3 — `@Guard` on a GraphQL resolver denied even a granted identity

**Severity:** High (authorization correctness)

**Affected package:** `@typeix/resty-graphql`

**Source:** `packages/resty-graphql/src/resolvers/request-scope.ts`,
`packages/resty-graphql/src/server/handler.ts`.

**Original defect:** resolver injectors were children of the module injector, so request-scoped
bindings on the HTTP request injector (`IDENTITY`, `IDENTITY_CONTEXT`) were invisible to the
`@Guard` method interceptor, which evaluated the guest identity and denied valid callers.

**Fix:** `createGraphQLHandler` passes the HTTP request injector into `createScope` /
`RequestScope`; the module-scoped resolver injector copies the request injector's local bindings
(except its own `Injector` token) so a request-scoped resolver sees the same request bindings a
controller does. `@typeix/di` gained `getLocalProviders()` for this.

**Spec:** `packages/testing/src/security/graphql-security-spec.ts › should allow a granted
identity and deny a viewer on a guarded resolver field`.

---

## S-4 — `@CurrentIdentity()` on a GraphQL resolver failed with `No provider Object`

**Severity:** Medium (API gap / developer experience)

**Affected package:** `@typeix/resty-graphql`

**Source:** `packages/resty-graphql/src/resolvers/argument-binder.ts`.

**Original defect:** only `@Inject` was recognised as a DI parameter decorator; any other
token-bearing decorator such as `@CurrentIdentity()` (built on
`createParameterDecorator(..., {token})`) fell back to the declared design type (`Object`).

**Fix:** `bindingOf` now treats any parameter decorator whose arguments carry a `token` as an
inject binding, so `@CurrentIdentity()` resolves the identity from the resolver injector (with
the request bindings copied by S-3's fix).

**Spec:** `packages/testing/src/security/graphql-security-spec.ts › should resolve
@CurrentIdentity on a resolver parameter`.

---

## A-1 — `@typeix/resty-aws-lambda` root barrel lacked the decorators

**Severity:** Low (non-critical inconsistency)

**Affected package:** `@typeix/resty-aws-lambda`

**Source:** `packages/resty-aws-lambda/src/index.ts`.

**Original defect:** only `lambdaServer`, `isGatewayProxyAuthEvent` and `isGatewayProxyEvent`
were exported; `LambdaEvent` and `LambdaContext` were reachable only through a deep path.

**Fix:** the package index now re-exports `LambdaEvent` and `LambdaContext` from
`./decorators/lambda`.

**Spec:** `packages/testing/src/transports/aws-lambda-spec.ts` (imports both decorators from
`@typeix/resty-aws-lambda`).

---

## Verification

After the fixes:

- `npm run build`: 22 projects succeeded.
- Root `npm test`: `lerna success` over 23 packages, including `@typeix/testing`
  (16 suites, 102 specs).
- Lint on all touched packages: 0 errors.

## Coverage notes and limitations

- No production code was modified just to make a test pass; each pinned spec in
  `packages/testing` was flipped to assert the corrected behaviour after the fix.
- Typeix does not expose a provider destroy hook or request cancellation callback; lifecycle
  verification covers scope destruction, not per-provider destructors.
- Some advanced transport lifecycle cases listed in the brief (gRPC call cancellation,
  streaming RPC cancellation, Socket.IO reconnection, BullMQ job cancellation) are not implemented
  in this suite because those APIs are not exposed or not required by the documented Typeix
  contract; they remain open follow-ups.
