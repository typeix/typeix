# Security isolation test report

Specs: `packages/testing/src/security/security-isolation-spec.ts`,
`packages/testing/src/security/graphql-security-spec.ts`. All tests run against a real listening
HTTP server with real requests.

## Executed (all passing; findings pinned as current behaviour)

| Case | Result |
| --- | --- |
| 40 concurrent authenticated requests with per-request `tenant:<name>:<tenant>:<grant>` bearer tokens behind a barrier | isolated: each response carries its own name, tenant and grants |
| Open rule `allow()` on `/sec/open` without credential | 200 |
| Missing token, malformed `Basic abc`, unknown bearer token | 401 |
| Token checker returning an identity with `expiresAt` in the past | **accepted (200)** — finding S-1 |
| Viewer on `@Guard("inGrant('EDITOR')")` / editor allowed | handler runs only for editor; guard denial returns 403 |
| Unmatched/nested route under `inGrant('EDITOR')` | anonymous 401, editor 200 |
| Method guard on POST with `may('article:write')` | viewer 403 without handler call, editor 200 |
| Guarded POST with malformed JSON body and viewer token | 403 before body parsing (returns `{message:"Forbidden",statusCode:403}`) |
| Throwing credential checker | **response 404** — finding S-2 |
| GraphQL endpoint under `anyRequest("identified()")` | anonymous 401; viewer 200 with identity read from `context.injector.get(IDENTITY)` |
| `@Guard("inGrant('EDITOR')")` on a GraphQL resolver field | **denied for both viewer and editor** — finding S-3 |
| `@CurrentIdentity()` parameter on a GraphQL resolver | **fails with `No provider Object`** — finding S-4 |

## Findings with source references

- **S-1 (medium)** `packages/resty-security/src/identity/model.ts:107` defines `isIdentityValid`, but
  `GuardChain.resolveIdentity` (`packages/resty-security/src/guard/chain.ts:298-310`) returns the
  authenticated identity without checking expiry. An expired identity is treated as authenticated.
- **S-2 (high, availability/observability)** a checker exception escapes `GuardChain.invoke`
  (`packages/resty-security/src/guard/chain.ts:308`); `Router.handleRequest` re-dispatches to the
  ERROR route and, without an `@OnError` route, the failed lookup overwrites the status with 404. A
  credential-backend outage is indistinguishable from an unknown route.
- **S-3 (high, authorization)** a resolver's injector is a child of the module injector
  (`packages/resty-graphql/src/server/handler.ts:296`, `src/resolvers/request-scope.ts:61`), so the
  request `IDENTITY`/`IDENTITY_CONTEXT` set by the guard chain on the HTTP request injector
  (`packages/resty-security/src/guard/chain.ts:155-163`) is not visible to the `@Guard` method
  interceptor. It evaluates the guest identity and denies valid callers.
- **S-4 (medium)** the graphql argument binder does not recognise `@CurrentIdentity`, falls back
  to the declared design type (`Object`) and fails with `No provider Object`. Reading the identity
  from `@Context()` (`context.injector.get(IDENTITY)`) works.

No authentication bypass was found on the REST pipeline itself. GraphQL's global route guard works
(the endpoint is 401 without a token); the defects are in per-resolver identity access. No
transport-level security bridge tests exist for WebSocket/STOMP/Kafka/BullMQ in this package —
those transports rely on the REST/GraphQL pipelines or application code.

Full findings and prioritised fixes: [`findings.md`](./findings.md).
