# web-boilerplate

An administration console for [`api-boilerplate`](../api-boilerplate), the NestJS RBAC / PBAC / ABAC API. It is built on the official Nuxt UI Dashboard template (Nuxt 4, Nuxt UI 4, Tailwind 4) and talks to the API only from its own server.

What you get:

- Sign-in with password, passkeys, Google or Facebook, protected by Cloudflare Turnstile. A second step by text message, email, authenticator app, backup code or passkey, or approval on another device.
- Self sign-up with admin approval, forgot password, and account recovery.
- Users, roles (with an ABAC grants editor), permission catalog, access policies, and an access simulator.
- **Audit trail** in plain words with before and after tables, **Audit logs** (raw events), **Request logs** with summary charts, and **Data retention** in Settings.
- Profile & security: change password, verification methods and their order, passkeys, authenticator app with a QR code, trusted and blocked devices, live sessions, notification choices.
- Notifications: a bell with unread counts, a two-pane inbox and keyboard shortcuts.
- Settings: feature switches, maintenance mode, verification policy, sign-up rules and retention.
- Single sign-on: register the apps that sign in with this dashboard.
- System console and planned activities (when the API has them on): change settings, restart servers and announce planned work.
- A "What's new" page (`app/data/whats-new.ts`).
- A UI that follows what the signed-in user may do (`useCan('users:create')`, route guards, hidden actions). The API still enforces everything.
- Light and dark mode, responsive layout, keyboard shortcuts, command palette.

## What's inside

```
app/                        Nuxt application (browser and SSR)
  pages/                    One file per screen: login, sign-up, forgot and reset password, recovery, dashboard, users, sign-up approvals,
                            recovery requests, roles, permissions, policies (+ new, simulate), audit-trail, audit-logs, request-logs,
                            notifications, settings, sso-clients, system (console and planned activities), profile, whats-new
  components/               Shared UI: PageShell, UserActions, GrantsEditor, ConditionEditor,
                            PolicyForm, DiffView, ConfirmModal, ConflictAlert, StatusBadge ...
  composables/              useRpc / useRpcData (the only way to reach the API), useAuth, useCan,
                            useNotify (error toasts with request ids), useFormErrors
  middleware/auth.global.ts Sign-in and per-page permission guard (definePageMeta({ permission }))
  middleware/audit-redirects.global.ts  Old audit page links go to the page that has their filters
  layouts/                  default (sidebar, permission-filtered menu) and auth (login)
  utils/                    Browser side of the transport (rpc-transport: batching, padding), Turnstile loader, error parsing, diff, grants model
server/
  routes/_rpc/              POST /_rpc (the single opaque endpoint) and GET /_rpc/key
  rpc/registry.ts           Allow-list: operation name -> exact API call
  rpc/execute.ts            Validates input, runs one operation, builds its result envelope
  rpc/batch.ts              Runs the operations of one request (reads in parallel, writes in order), per-operation isolation
  rpc/transport.ts          Opens encrypted requests (batches), seals padded responses
  utils/upstream.ts         API client: request signing, X-Response-Key, decryption, path allow-list, downgrade protection
  utils/signing.ts          HMAC-SHA256 request signer (canonical string, test vectors)
  utils/turnstile.ts        Cloudflare Turnstile siteverify (fail closed)
  utils/csp.ts              Content-Security-Policy builder
  utils/authed-client.ts    Bearer handling, refresh on expiry or 401, session clearing
  utils/token-refresher.ts  Single-flight refresh with a grace window
  utils/session.ts          h3 sealed, httpOnly session cookie
  utils/env.ts              Zod-validated configuration (fails at startup)
  utils/request-guard.ts    CSRF check, rate limiter, replay guard
  middleware/               Security headers and CSP; SSR hook that lets pages call operations in-process
  plugins/                  Env validation at boot, CSP nonce injection
shared/
  crypto/jwe.ts             The one JWE module (ECDH-ES + A256GCM, WebCrypto) used by both encryption layers
  rpc/padding.ts            Fixed-size buckets for request and response plaintext
  rpc/contract.ts           Operation names, zod input schemas and output types, shared by browser and server
  types/api.ts              Types of the API payloads
tests/
  unit/                     Vitest: JWE, upstream, refresh, CSRF, transport, registry, env, utils
  nuxt/                     Vitest in the Nuxt environment: composables and components
  e2e/                      Playwright tests (sign-in, sign-up, forgot password, notifications) against the local API
scripts/api-types.mjs       npm run api:types (generates shared/api/schema.d.ts from the running API)
```

## Architecture

```
 Browser                      Nuxt server (Nitro)                          API (NestJS)
 -------                      -------------------                          ------------
 HTML document  <------SSR--- pages call operations in-process
                              (no HTTP, no encryption needed)

 click / filter / form
   |  calls made in the same tick are queued (<= 20, ~10 ms)
   |  JWE #1: padded batch encrypted to the BFF key (ECDH-ES + A256GCM)
   +----------- POST /_rpc ------------------------->  open + CSRF + replay check
                                                       per operation: zod-validate, allow-list,
                                                         rate limit, bearer from sealed cookie
                                                       sign request (HMAC), JWE #2 key in X-Response-Key
                                                       +----- GET/POST /api/v1/... ---->
                                                       <----- application/jose --------+
                                                       decrypt, check kid/rid/iat
   <----------- JWE #1': padded array of results  --+
                encrypted to the browser's one-off response key
```

- The browser only ever sends `POST /_rpc` with an opaque body, and only ever sees ciphertext. It never learns the API address, the endpoint paths, the tokens, or the raw API JSON.
- A full page load shows a single document request. Data for the page is fetched on the server while rendering.
- There is no generic proxy. Each operation (`users.list`, `roles.updateGrants`, `policies.simulate`, ...) is declared once in `server/rpc/registry.ts` with a zod schema in `shared/rpc/contract.ts`.

### Layer 1: browser to server

- The server holds a P-256 key pair in memory and rotates it (`NUXT_RPC_KEY_ROTATION_SECONDS`, default 600; the previous key is kept for 10 minutes). The current public key is delivered in the SSR payload, with `GET /_rpc/key` as a fallback. If a browser uses a key that rotated away, the server answers `rpc_key_stale` with the new public key and the client retries once.
- The browser generates a non-extractable P-256 key pair with WebCrypto, rotates it every 5 minutes, and sends the public half inside each encrypted request. The server encrypts the answer to it.
- Every request carries a random id (`rid`) in the protected header. The response is bound to the same `rid`. The server rejects replayed ids and requests whose `iat` is more than 120 seconds off.
- Format: compact JWE, `ECDH-ES` + `A256GCM`, `kid`, `rid`, `iat`. Same format as the API contract.

#### Padding and batching

Both go inside the encryption, so the wire shows only a ciphertext of a fixed size.

- Padding: every request and response plaintext is padded with random filler (field `p`, stripped by the receiver) to 1 KiB, 4 KiB, 16 KiB, 64 KiB, then multiples of 64 KiB. The ciphertext length is therefore the bucket, not the operation: `auth.me` and `users.create` are indistinguishable by size unless their content crosses a bucket boundary. Larger answers (a long list) still show their bucket.
- Batching: the browser client queues calls made in the same tick (or within ~10 ms, at most 20) and sends them as one `POST /_rpc`. The plaintext is `{ calls: [{ op, input }...] }` and the answer is `{ results: [envelope...] }`, matched by position, each with its own success or error. A single call is a batch of one, so single and multiple operations look alike.
- On the server each operation is validated, rate limited (one hit per operation) and executed on its own. Consecutive read-only operations run concurrently, writes run one at a time in order. A failure, a crash or a 429 in one operation never reaches another. Transport-level failures (bad key, CSRF, rate limit of the request itself, network) fail the whole batch.

### Layer 2: server to API

Request signing follows `api-boilerplate/docs/request-signing.md`; response encryption follows `api-boilerplate/docs/response-encryption.md`.

Signing: every upstream request carries `X-Signature-Key-Id`, `-Timestamp`, `-Nonce` and `X-Signature`, an HMAC-SHA256 over `v1`, method, the exact request target (path and query as sent), timestamp, nonce, `X-Request-Id`, `X-Response-Key` and the SHA-256 of the exact body bytes (the same bytes that are sent). Every attempt, including the retry after a refresh, gets a new nonce. The unit tests reproduce the API's published test vectors. Without a configured key nothing is signed (development only); production refuses to start without one.

Response encryption:

- A key pair rotated every `NUXT_RESPONSE_KEY_ROTATION_SECONDS` (default 300), previous key kept 60 seconds, memory only, private keys non-extractable.
- `X-Response-Key` and `X-Request-Id` on every call. The response is accepted only if `Content-Type` is `application/jose`, `alg`/`enc` are exact, `kid` is a held key, `rid` equals the request id and `iat` is within 120 seconds.
- With `NUXT_API_RESPONSE_ENCRYPTION=required` (default) a plain response is rejected as a downgrade, except the two plaintext 400s of the contract (`response_key_required`, `invalid_response_key`).

## Security model

| Concern | How it is handled |
| --- | --- |
| Tokens | Access and refresh tokens live only in an h3 sealed session cookie: `HttpOnly`, `SameSite=Strict`, `Secure` in production, `__Host-` prefix when secure. Never in JS, storage, URLs or API responses to the browser. |
| Refresh | Proactive when the access token is about to expire, and once on a 401. Single-flight per refresh token: concurrent requests share one rotation. A short grace window (`NUXT_REFRESH_GRACE_SECONDS`) answers late requests that still carry the old token, so the API's reuse detection is never tripped. A failed refresh clears the session. |
| CSRF | `SameSite=Strict`, plus on `/_rpc`: POST only, `Origin` must be in `NUXT_APP_ORIGINS`, `Sec-Fetch-Site` must be `same-origin` when present, a custom `x-rpc` header, and `Content-Type: application/jose`. |
| Direct API access | With `NUXT_API_SIGNING_KEY_ID` / `NUXT_API_SIGNING_KEY` and `REQUEST_SIGNING=required` on the API, requests that do not come from this server (curl, scripts, headless browsers) get 401. Signing complements network isolation, it does not replace it. |
| Bots on sign-in | Cloudflare Turnstile on the login and two-step steps. The token travels inside the encrypted `auth.login` input and is verified by the BFF (`siteverify` with secret, token and client IP, 5 s timeout) before the API is called. Any failure, timeout or network error rejects the attempt (fail closed). Tokens are single use, so each submit renews the widget. Optional `hostname` and `action` checks. |
| Reachable API surface | Only the operations in the registry. Every upstream path must match `/api/v1/<segments>` of lowercase letters, digits and dashes; ids are validated as UUIDs. `/api/metrics`, `/docs`, `/api/health` and the token endpoints (`login`, `refresh`, `logout`) are unreachable from operations. Browser cookies are never forwarded upstream. |
| Input | Every operation validates its input with zod before anything is sent. The API validates again. |
| Headers | CSP (`script-src 'self'` plus a per-request nonce in production, `frame-ancestors 'none'`, `connect-src 'self'`; `https://challenges.cloudflare.com` is added to `script-src`, `frame-src` and `connect-src`, and nothing else, when Turnstile is on), `X-Frame-Options`, `Referrer-Policy: no-referrer`, COOP/CORP, `Permissions-Policy`, HSTS when secure, `Cache-Control: no-store` for pages and RPC. |
| Abuse | Per-IP rate limit on `/_rpc` and a stricter one on sign-in. The client IP is forwarded as `X-Forwarded-For` so the API's own throttling sees real clients (the API must trust this proxy for it to apply). |
| Configuration | Zod-validated at startup; the server refuses to boot on bad values and names the variable. Production requires `NUXT_APP_ORIGINS` and a non-placeholder secret. |
| Build | No `console` or `debugger` in production client code, no source maps, no payload logging on either side. |
| Redirects | `?redirect=` is accepted only as a local path. |

### What this does and does not protect

Honestly: DevTools still shows that requests happen. You can see `POST /_rpc` calls, their timing, their rough size (the padding bucket), their count and the response status, and the Turnstile iframe talks to Cloudflare. What it cannot show is what they contain: which operation, which input, which data. The encryption layers stop casual inspection in DevTools and leaking through proxies, logs, browser extensions that read network traffic, and error trackers. They do not hide data from the signed-in user's own browser: the page has to decrypt and render what the user is allowed to see, so anyone with that session can read it. The server still enforces every permission; the permission-aware UI is a convenience, not a control. TLS remains required in production. In-memory keys mean each instance has its own; with several instances use sticky sessions or accept an occasional key-stale retry. The refresh grace window is also per instance (running several instances behind a load balancer needs sticky sessions for refresh to stay single-flight).

## Quick start

From the repository root: `node scripts/setup.mjs`, then `node scripts/dev.mjs`. The web app runs on <http://localhost:3001>. Sign in at `/login` with the admin that setup printed. The steps, the manual way and common problems are in [`../docs/build/set-up.md`](../docs/build/set-up.md). `.env.example` holds Cloudflare's test keys for the bot check, so sign-in works locally.

## Environment variables

All are read on the server only. See `.env.example` for the full, commented list.

| Variable | Default | Purpose |
| --- | --- | --- |
| `NUXT_API_BASE_URL` | required | API origin |
| `NUXT_SESSION_PASSWORD` | required | Seals the session cookie, 32+ characters |
| `NUXT_APP_ORIGINS` | `http://localhost:3001` (dev) | Allowed `Origin` values; required in production |
| `NUXT_API_RESPONSE_ENCRYPTION` | `required` | `off`, `optional` or `required` (must match the API's `RESPONSE_ENCRYPTION` or be stricter) |
| `NUXT_RESPONSE_KEY_ROTATION_SECONDS` | `300` | Rotation of the API response key |
| `NUXT_RPC_KEY_ROTATION_SECONDS` | `600` | Rotation of the browser-to-server key |
| `NUXT_SESSION_COOKIE_SECURE` | production only | Force the `Secure` flag on or off |
| `NUXT_SESSION_MAX_AGE_SECONDS` | `604800` | Cookie lifetime |
| `NUXT_REFRESH_GRACE_SECONDS` | `20` | Refresh grace window |
| `NUXT_UPSTREAM_TIMEOUT_MS` | `15000` | API call timeout |
| `NUXT_FORWARD_CLIENT_IP`, `NUXT_TRUST_PROXY` | `true`, `false` | Client IP handling |
| `NUXT_RATE_LIMIT_PER_MINUTE`, `NUXT_LOGIN_RATE_LIMIT_PER_MINUTE` | `600`, `10` | Per-IP limits (`/_rpc` counts one hit per operation) |
| `NUXT_API_SIGNING_KEY_ID`, `NUXT_API_SIGNING_KEY` | unset | Request signing: the `kid` (1-32 of `A-Za-z0-9_-`) and the secret (base64url, at least 32 bytes decoded). Both or neither. Optional in development, required in production |
| `NUXT_PUBLIC_TURNSTILE_SITE_KEY`, `NUXT_TURNSTILE_SECRET_KEY` | unset | Cloudflare Turnstile. Both or neither (neither = off). Required in production. The site key is public by design |
| `NUXT_TURNSTILE_EXPECTED_HOSTNAME`, `NUXT_TURNSTILE_EXPECTED_ACTION` | unset | Optional: reject tokens issued for another hostname or action (the widget uses `login`) |

`.env.example` ships Cloudflare's always-pass test keys (site `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA`) so sign-in works locally. They accept any token, so never use them in production. Cloudflare also documents always-fail (`2x...`) and forced-challenge (`3x...`) keys for testing the failure paths.

### Rotating the signing key

1. Generate a secret: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` and pick a new `kid` (for example `k2`).
2. On the API, add it to `REQUEST_SIGNING_KEYS` next to the old one (`k1:...,k2:...`) and deploy. Every listed key is accepted.
3. Set `NUXT_API_SIGNING_KEY_ID=k2` and `NUXT_API_SIGNING_KEY=<new secret>` here and redeploy or restart.
4. Remove `k1` from the API.

Other keys: the BFF and response key rings rotate by themselves (`NUXT_RPC_KEY_ROTATION_SECONDS`, `NUXT_RESPONSE_KEY_ROTATION_SECONDS`). To rotate `NUXT_SESSION_PASSWORD`, replace it and restart; everyone signs in again. To rotate the Turnstile secret, create the new secret in the Cloudflare dashboard, update `NUXT_TURNSTILE_SECRET_KEY` and restart.

## Scripts

| Script | Does |
| --- | --- |
| `npm run dev` | Dev server on port 3001 |
| `npm run build` / `npm run preview` | Production build / run it on port 3001 |
| `npm run typecheck` | `nuxt typecheck` (vue-tsc) |
| `npm run lint` / `lint:fix` | ESLint (`@nuxt/eslint`, with the Nuxt UI class rules) |
| `npm test` | Vitest: unit tests and Nuxt-environment tests. No API needed |
| `npm run test:e2e` | Playwright tests (sign in with Turnstile, list and create users, sign-up, forgot password, notifications). Uses the installed Edge, starts its own dev server on port 3011 (`E2E_PORT` to change; `NUXT_IGNORE_LOCK` lets it coexist with a dev server on 3001), and needs the API running and internet access to Cloudflare |
| `npm run api:types` | Generates `shared/api/schema.d.ts` from the running API's OpenAPI document, to diff against `shared/types/api.ts` when the API changes |

## Adding a page or an operation

The full steps, with code, are in [`../docs/build/your-first-feature.md`](../docs/build/your-first-feature.md) (stages 6 and 7). In short: declare the operation in `shared/rpc/contract.ts` and `server/rpc/registry.ts`, create the page in `app/pages/`, guard it with `definePageMeta({ permission })`, and add a menu entry in `app/layouts/default.vue`.

For an endpoint that needs a step-up check, pass `stepUp: 'sensitive'` to `ctx.api`. The token stays in the sealed session, and the browser's call is retried once after the step-up dialog. Add the operation to `STEP_UP_ACTION_LABELS` in `shared/types/step-up-actions.ts` too: the other device shows that plain label when someone approves the check there, and `tests/unit/step-up-actions.test.ts` fails when one is missing.

## Identity, MFA, notifications and maintenance

- **Apps outside the dashboard.** The dashboard has no sample pages. `examples/sso-sample-app` is a separate app that signs in through single sign-on; when it asks for a check, the approval window here says "<app name> asks you to confirm: <what>".

- **Secrets stay server-side.** The `mfaToken`, step-up tokens and OAuth state live in the sealed session (`mfa`, `su`) and a short-lived sealed `oauth` cookie. The browser only sees the list of methods.
- **Social login** completes in `server/routes/auth/oauth/[provider]/callback.get.ts`. Register `<origin>/auth/oauth/google/callback` and `.../facebook/callback` in the API's `OAUTH_REDIRECT_URIS`.
- **Step-up.** When an op answers `403 step_up_required`, `useRpc` opens `StepUpDialog`, then retries the op once.
- **Passkeys and approval on another device.** The sign-in ticket for a passkey and the waiting state for an approval stay in the sealed session too. `ApprovalPrompt` shows requests from other devices, with the action named, and the System console and planned activities have their own operations in `server/rpc/system-console.ts` and `system-activities.ts`.
- **Switches.** `useSystemStatus()` polls `/api/v1/status`. Use `useFeature('auth.signup')` to hide entry points, and `maintenanceGate()` decides when the maintenance page shows.
- **Sign-up on/off** is the `auth.signup` feature switch (Settings, Features). Saving it on also sets the older `signup.enabled` flag so the two cannot disagree.

## Testing

- `npm test` runs `tests/unit` (plain Node) and `tests/nuxt` (Nuxt environment with happy-dom).
- Crypto: the RFC 7518 Appendix C ECDH-ES known-answer vector, round trips, tampering, wrong kid, rid and iat checks, header member allow-list, canonical base64url, key rotation.
- Server: path allow-list, downgrade protection against a fake encrypting API, refresh single-flight and grace, retry-once on 401, session clearing, CSRF, rate limits, replay, env validation.
- Signing: the API's published test vectors, the canonical string, and a check that the signature covers the bytes actually sent. Turnstile: success, failure, timeout, network error and hostname/action mismatch all tested with a mocked `fetch`. Padding: equal ciphertext length within a bucket. Batching: one request for many calls, per-call results and errors, isolation, concurrency rules.
- The e2e test also asserts that the browser makes no request to the API and that `/_rpc` bodies are ciphertext.

## Deploying

See [`../docs/build/go-live.md`](../docs/build/go-live.md) for the checklist. In short: `npm run build`, then run `node .output/server/index.mjs` behind TLS with the production settings.
