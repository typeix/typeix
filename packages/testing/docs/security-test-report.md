# Security isolation test report

Specs: `packages/testing/src/security/security-isolation-spec.ts`,
`packages/testing/src/security/graphql-security-spec.ts`. All tests run against a real listening
HTTP server with real requests.

## Executed (all passing)

| Case | Result |
| --- | --- |
| 40 concurrent authenticated requests with per-request `tenant:<name>:<tenant>:<grant>` bearer tokens behind a barrier | isolated: each response carries its own name, tenant and grants |
| Open rule `allow()` on `/sec/open` without credential | 200 |
| Missing token, malformed `Basic abc`, unknown bearer token | 401 |
| Token checker returning an identity with `expiresAt` in the past | 401 (treated as guest) |
| Viewer on `@Guard("inGrant('EDITOR')")` / editor allowed | handler runs only for editor; guard denial returns 403 |
| Unmatched/nested route under `inGrant('EDITOR')` | anonymous 401, editor 200 |
| Method guard on POST with `may('article:write')` | viewer 403 without handler call, editor 200 |
| Guarded POST with malformed JSON body and viewer token | 403 before body parsing (returns `{message:"Forbidden",statusCode:403}`) |
| Throwing credential checker | 401 (treated as authentication failure) |
| GraphQL endpoint under `anyRequest("identified()")` | anonymous 401; viewer 200 with identity read from `context.injector.get(IDENTITY)` |
| `@Guard("inGrant('EDITOR')")` on a GraphQL resolver field | viewer denied, editor allowed |
| `@CurrentIdentity()` parameter on a GraphQL resolver | resolves the current identity |

## Resolved findings with source references

- **S-1 (medium, fixed)** `GuardChain.resolveIdentity`
  (`packages/resty-security/src/guard/chain.ts`) now validates the authenticated identity with
  `isIdentityValid`; an expired or unauthenticated identity falls back to guest.
- **S-2 (high, fixed)** a throwing checker is caught in `resolveIdentity` and treated as a failed
  authentication; the exception no longer escapes the guard chain (and R-1 no longer turns it into
  a 404).
- **S-3 (high, fixed)** `createGraphQLHandler` passes the HTTP request injector into `RequestScope`;
  each resolver injector copies the request injector's local bindings (identity, identity context,
  request, response, resolved route) so `@Guard` on a resolver sees the request identity.
- **S-4 (medium, fixed)** the GraphQL argument binder treats any parameter decorator carrying a
  `token` as an inject binding, so `@CurrentIdentity()` resolves the identity on resolver
  parameters.

No authentication bypass was found on the REST pipeline itself. GraphQL's global route guard works
and per-resolver guards/identities now behave consistently with REST controllers. No
transport-level security bridge tests exist for WebSocket/STOMP/Kafka/BullMQ in this package —
those transports rely on the REST/GraphQL pipelines or application code.

Full resolved list: [`findings.md`](./findings.md).
