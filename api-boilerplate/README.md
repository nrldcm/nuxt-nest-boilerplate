# api-boilerplate

A secure NestJS 12 API boilerplate (Node.js 26, ESM TypeScript) for user management with layered access control, built to run on PostgreSQL, MySQL or SQL Server with the same code and the same tests.

- **Sign-in and verification**: password, passkeys, Google and Facebook, and a second step by text message, email, authenticator app, backup code or passkey. Two verification contexts exist, `login` and `sensitive`. A sign-in or a sensitive action can be approved on another device, and that device says what it is for. Devices can be trusted or blocked. Details: [docs/identity-and-mfa.md](docs/identity-and-mfa.md).
- **Access control**: RBAC (roles carry permission grants), PBAC (runtime allow/deny policies; a matching deny always wins) and ABAC (conditions over `subject.*`, `resource.*` and `env.*`, also translated to SQL so list endpoints only return rows the caller may read).
- **Audit trail**: who changed what in plain words ("Juan updated Maria's account: Department Sales → Marketing"), with before and after values (secrets only show as changed). **Audit logs** are the raw events: sign-ins, security events and the same changes with their details. **Request logs** are every HTTP request. See [docs/audit.md](docs/audit.md).
- **HTTP request logs** (the web app's *Request logs* page): every request is stored in `audit_logs`, written to stdout as a JSON line (for Loki) and counted in Prometheus metrics.
- **Data retention**: how long audit data is kept is set in Settings (audit trail 365 days, audit logs and request logs 90 days by default). A value is 0 (keep forever) or 90 to 3650 days, and entries newer than 90 days are never deleted.
- **Notifications**: an in-app inbox, email and text messages through providers with fail-over, and one email design with your name, color and logo (`EMAIL_BRAND_NAME`, `EMAIL_BRAND_COLOR`, `EMAIL_LOGO_URL`; preview with `npm run email:preview`).
- **Operations**: feature switches and maintenance mode, planned activities with notices, read replicas, and an optional System console (off by default) to change settings and restart servers.
- **Single sign-on provider** for other apps, with "confirm it is you" checks and messages from apps (the `notifications` scope). See [docs/sso.md](docs/sso.md).
- **Response-body encryption**: clients send a short-lived P-256 public key and get responses encrypted to it (JWE, ECDH-ES + A256GCM). The contract is in [docs/response-encryption.md](docs/response-encryption.md).
- **Request signing**: an optional HMAC-SHA256 signature on every request, so only trusted callers (such as the web app's server) get through. The contract is in [docs/request-signing.md](docs/request-signing.md).
- **Security defaults**: Helmet and a strict CSP, rate limits, account lockout, rotating refresh tokens with reuse detection, TOTP MFA, session revocation, strict validation and error hygiene.

A sample app that plugs into the core's single sign-on, "confirm it is you" and notifications, with no dependencies, is in [`../examples/sso-sample-app`](../examples/sso-sample-app). The app-side contracts are in [docs/sso.md](docs/sso.md).

The companion Nuxt frontend lives in [`../web-boilerplate`](../web-boilerplate). It talks to this API through a server-side layer that holds the response keys.

## What's inside

```
src/
  main.ts, app.module.ts      Entry point and root module
  app.setup.ts                HTTP wiring shared with the e2e tests: middleware, CORS, versioning, filters, OpenAPI
  config/                     Zod-validated environment (env.ts)
  common/
    crypto/                   JWE (ECDH-ES + A256GCM), the response-encryption middleware and HMAC request signing
    http/                     Global exception filter, error schema, pagination
    request-context.ts        Request id and client info per request (AsyncLocalStorage)
    rate-limit.module.ts      Throttling per user or IP
    validation.ts             Zod helpers for the validation pipe
  auth/                       Login, refresh rotation, logout, change password, MFA methods, step-up, approvals on another device,
                              passkeys, devices, sessions, social login, sign-up, password reset, account recovery
  settings/                   Organization settings (verification policy, sign-up, notification limits, retention), feature switches, maintenance mode, GET /status
  notifications/              Email and SMS delivery (outbox, retries, provider failover), email design, templates, per-user in-app inbox
  users/                      User CRUD, status, unlock, sessions, role assignment, password reset, sign-up approval
  roles/                      Roles and their permission grants
  policies/                   Allow/deny policies, simulation, attribute catalogue
  access-control/             Decision engine: permissions, conditions, evaluator, SQL translation, delegation rules
  audit/                      Audit trail, audit logs, HTTP request logs, retention
  sso/                        Single sign-on provider (OpenID Connect), connected apps, messages from apps
  system/                     System console: runtime configuration, versions, restarts
  schedule/                   Planned activities, notices and the runner
  metrics/                    Prometheus endpoint and counters
  health/                     Liveness and readiness
  database/                   TypeORM options, column helpers, read replicas, CLI (db:create, migrate, seed), migrations per dialect
test/                         E2E and integration suites (run against dist/ and a real database)
scripts/                      dev-inbox, email-preview, test-all-databases, migration generator, OpenAPI export, SSO key and test client
docs/                         identity-and-mfa.md, audit.md, sso.md, database.md, request-signing.md, response-encryption.md
```

Unit tests sit beside the code as `*.spec.ts`.

## Quick start

From the repository root: `node scripts/setup.mjs`, then `node scripts/dev.mjs`. The steps, the manual way, other databases and common problems are in [`../docs/build/set-up.md`](../docs/build/set-up.md).

| What | URL |
| --- | --- |
| API | http://localhost:3000/api/v1 |
| Swagger UI | http://localhost:3000/docs (OpenAPI JSON at `/docs/openapi.json`; off in production unless `SWAGGER_ENABLED=true`) |
| Liveness / readiness | `/api/health`, `/api/health/ready` |
| Prometheus | `/api/metrics` |

Locally, emails and texts are stored instead of sent. Run `npm run dev:inbox` to see the codes and links (add `-- --once` to print and exit, or an email address to filter). `npm run email:preview` writes every email with your branding to one HTML file.

### Databases

PostgreSQL, MySQL and SQL Server use the same code and the same tests. Each has its own migrations in `src/database/migrations/<db>/`. How to pick one, start it and use a read replica: [`../docs/build/choose-your-database.md`](../docs/build/choose-your-database.md).

## Access model

Every route is denied unless it declares a permission (`@RequirePermission('users:update')`), is marked `@Public()`, or is open to any signed-in user.

A decision combines three layers:

1. **Deny policies** (PBAC). If any enabled deny policy matches, the request is denied, whatever the roles say. A policy that cannot be evaluated also denies (fail closed).
2. **Role grants** (RBAC) and **allow policies** (PBAC). At least one must match.
3. **Conditions** (ABAC) on any grant or policy, for example `{ "attr": "resource.department", "op": "eq", "value": { "ref": "subject.department" } }`.

For list endpoints the matching conditions are translated to SQL, so pagination and totals are correct.

Seeded roles:

| Role | Level | Can |
| --- | --- | --- |
| `super_admin` | 1000 | everything except the system tools (`*` does not cover `system:*`); assignable only by the seed |
| `developer` | 900 | System console, restarts and planned activities; reads the audit trail and logs |
| `admin` | 500 | users below its level, sign-up approvals and MFA recovery; reads the audit trail and logs |
| `auditor` | 300 | read-only: users, audit trail and logs |
| `manager` | 200 | users of its own department; may edit only first and last name |
| `user` | 100 | its own profile; may edit only first and last name |

Rules that prevent privilege escalation:

- You can only manage users and roles below your own level.
- Admin actions cannot target your own account.
- You can only grant permissions you hold without conditions.
- Built-in roles and policies are immutable.
- A deny policy cannot cover `policies:*`, so access to fix policies is never lost.

`POST /api/v1/policies/simulate` explains any decision. `GET /api/v1/policies/attributes` lists the attributes a condition can use, taken from `src/access-control/attributes.ts`. The web app builds its rule forms from that answer, so a new attribute needs no change there:

| On an attribute | What it does |
| --- | --- |
| `type`, `enum` | Decide which comparisons and which input the forms offer |
| `label` | The name people see. Without it, the attribute name split into words |
| `input` | `hour`, `weekday` or `role`, when the type alone does not say how to ask for the value |
| `advanced` | Works in conditions, but the forms do not offer it |

**Time.** `env.localHour` and `env.localDay` use the time zone of `SCHEDULE_DEFAULT_TIMEZONE`, including daylight saving time. Changing that setting moves every rule that uses them. `env.hour` and `env.dayOfWeek` are UTC; rules that use them keep working.

## Security features

- **Tokens and passwords**
  - Short-lived JWT access tokens (`at+jwt`, issuer and audience checked).
  - Rotating refresh tokens; reusing a refresh token revokes its whole family.
  - "Log out everywhere", admin session revocation (`DELETE /api/v1/users/:id/sessions`) and password changes invalidate existing tokens.
  - scrypt password hashing with transparent rehash, a strong password policy, and a timing-safe login with a generic error message.
  - Account lockout after `LOGIN_MAX_ATTEMPTS` failures (`LOGIN_LOCKOUT_MINUTES`); admins can unlock.
  - TOTP MFA with recovery codes; MFA secrets are encrypted at rest.
  - Multi-method verification (SMS, email, authenticator app, backup codes, passkeys, approval on another device) chosen by an organization policy for two contexts, `login` and `sensitive`, and by each person's own order. Login answers `401 mfa_required` with an `mfaToken`; continue with `POST /auth/mfa/challenge` and `POST /auth/mfa/verify`. When a check is required and a person has no other way, a code to their verified email is offered.
  - Passkeys (WebAuthn): sign in with no password, or use one as a second factor and for step-up. Needs `WEBAUTHN_*` only when the web app is not on the `WEB_BASE_URL` domain.
  - Approve on another device: a sign-in or a step-up waits until a device that is already signed in approves it, with the action named ("Someone on {device} wants to: Change your password").
  - Step-up: sensitive routes carry `@RequireStepUp('sensitive')` and need an `X-Step-Up` token from `POST /auth/step-up/start` + `/verify`.
  - SMS codes are limited per user, number and address, with a wait that grows from 60 s to 15 min and an hourly budget for the whole service. Email sign-in and step-up codes only have a 60 s wait. Confirming a new email address is still limited.
  - Devices (`X-Device-Id`, stored hashed), new-device email alerts, trusted devices (skip the sign-in code for a set number of days, 7 by default) and blocked devices (cannot sign in even with the right password).
  - Account recovery: when every method is lost, a person asks for help and an admin approves or rejects it.
  - Maintenance mode and per-feature switches (`@Feature(key)`), public `GET /api/v1/status`. Details: [docs/identity-and-mfa.md](docs/identity-and-mfa.md).
- **HTTP hardening**
  - Helmet with a strict CSP on the API (a relaxed one only for `/docs`), HSTS, `no-store` caching, and no `x-powered-by`.
  - Strict CORS allowlist (`CORS_ORIGINS`).
  - Body size limit; strict input validation (Zod, unknown fields rejected).
  - Rate limits per user or IP, with a stricter limit on sign-in endpoints.
  - Request ids (`X-Request-Id`) on every response and in every error body.
  - Errors never leak internals; 5xx responses are generic and logged with the request id.
- **Response encryption**
  - `RESPONSE_ENCRYPTION=off|optional|required`. With a valid `X-Response-Key` header, success and error bodies are returned as `application/jose` JWE, with a fresh ephemeral key per response, bound to the request id.
  - The API keeps no long-term decryption secret; clients rotate their keys. Details, modes and the client checklist: [docs/response-encryption.md](docs/response-encryption.md).
- **Request signing**
  - `REQUEST_SIGNING=off|required` and `REQUEST_SIGNING_KEYS=kid:secret,...`. In `required` mode every request except health, metrics and docs must carry `X-Signature-Key-Id`, `X-Signature-Timestamp`, `X-Signature-Nonce` and `X-Signature`: an HMAC-SHA256 over the method, path and query, timestamp, nonce, request id, response key and the SHA-256 of the raw body.
  - Timestamps must be within 30 s of the server clock, nonces are single-use for 60 s (in-memory cache, one per instance), and the comparison is constant time. Every failure is the same `401` (`invalid_signature`), encrypted when the client sent a valid `X-Response-Key`.
  - Several keys can be listed at once for rotation. `signRequest()` in `src/common/crypto/request-signing.ts` is the reference client; the contract and test vectors are in [docs/request-signing.md](docs/request-signing.md).
  - Generate a key: `node -e "console.log('k1:'+require('crypto').randomBytes(32).toString('base64url'))"`. The `X-Signature` header is never stored in the request audit log.
- **Data integrity**
  - Optimistic locking (`row_version`, 409 on conflict).
  - Conditional single-statement writes where races matter.
  - Soft-deleted users free their email.

## Observability

- `audit_trail` table: `GET /api/v1/audit-trail` (the raw events, shown as *Audit logs*), `GET /api/v1/audit-trail/changes` (the readable trail, shown as *Audit trail*) and `GET /api/v1/audit-trail/filters` (`audit-trail:read`).
- `audit_logs` table (shown as *Request logs*): `GET /api/v1/audit-logs`, `/summary`, `/retention` and `/:id` (`audit-logs:read`). Rows are written in batches off the request path and purged in batches after the days set in Settings (default `AUDIT_LOG_RETENTION_DAYS`; the audit trail uses `AUDIT_TRAIL_RETENTION_DAYS`). The `x-response-key` header is never stored; credentials and cookies are redacted.
- Each request is also logged to stdout as a JSON line `{"event":"http_request",...}` (`AUDIT_LOG_STDOUT`), ready for Loki (promtail or any log shipper).
- `GET /api/metrics` (Prometheus, for Grafana):
  - `http_requests_total{method,route,status}` and `http_request_duration_seconds` (histogram).
  - `audit_log_dropped_total`.
  - Process CPU and memory, and event-loop lag.
  - Set `METRICS_TOKEN` and send it as a bearer token. In production the endpoint is served only when a token is set.

This repository ships the signals, not the Grafana, Loki or Prometheus deployment. A scrape job:

```yaml
scrape_configs:
  - job_name: api-boilerplate
    metrics_path: /api/metrics
    authorization: { credentials: <METRICS_TOKEN> }
    static_configs: [{ targets: ['api:3000'] }]
```

## Database

Indexes, pagination, pool sizing and read replicas (`DB_READ_REPLICAS`) are described in [docs/database.md](docs/database.md). Lists and reports read from the replicas, and everything else uses the main database; if a replica is down, reads fall back to the main one. `docker compose --profile replicas up -d postgres postgres-replica` (PostgreSQL) and `--profile mysql-replicas` (MySQL) start development replicas. SQL Server needs an availability group.

## Documentation

| Page | Covers |
| --- | --- |
| [docs/identity-and-mfa.md](docs/identity-and-mfa.md) | Sign-up, social login, verification methods and contexts, passkeys, approval on another device, devices, sessions, notifications, System console, planned activities, feature switches |
| [docs/audit.md](docs/audit.md) | Audit trail, audit logs, request logs, retention |
| [docs/sso.md](docs/sso.md) | Single sign-on, "confirm it is you", messages from apps |
| [docs/database.md](docs/database.md) | Read replicas, indexes, pool sizes |
| [docs/request-signing.md](docs/request-signing.md), [docs/response-encryption.md](docs/response-encryption.md) | The contract with the web server |

## Scripts

| Script | Does |
| --- | --- |
| `npm run start:dev` | Watch mode |
| `npm run build` / `npm start` | Compile to `dist/`, run it |
| `npm run setup` | Build, create the database, migrate, seed |
| `npm run migration:run` / `migration:revert` | Apply / undo migrations |
| `npm run migration:generate -- <Name>` | Generate a migration for all three databases (needs all three containers) |
| `npm run db:create` | Create the database if it does not exist (part of `setup`) |
| `npm run seed` | Sync permissions, built-in roles and policies; create the super admin |
| `npm run dev:inbox` | Show the codes and links the API would email or text (development only) |
| `npm run email:preview` | Write every email with your branding to one HTML file |
| `npm run openapi:export` | Write `openapi.json` (for typed client generators). Needs a built app and a reachable database |
| `node scripts/generate-sso-key.mjs` | Print a signing key for single sign-on (`SSO_SIGNING_KEYS`) |
| `node scripts/sso-test-client.mjs` | A small test app that tries the single sign-on flow locally ([docs/sso.md](docs/sso.md)) |
| `npm test` | Unit tests (Vitest) |
| `npm run build && npm run test:e2e` | E2E and integration tests on `E2E_DB` (default `postgres`) |
| `npm run test:e2e:all` | Build once, then run E2E and integration tests on PostgreSQL, MySQL and SQL Server |
| `npm run test:e2e:replicas` | The same, with the primary acting as its own read replica to prove the routing |
| `npm run lint` / `npm run typecheck` | oxlint / tsc |

## Testing

- **Unit** (`npm test`): services, guards, the access-control engine, the JWE module (including the RFC 7518 Appendix C known-answer vector), the encryption middleware and request signing (with the documented test vectors). No database needed.
- **E2E and integration** (`test/`): boot the compiled app against a real database, using a separate `app_e2e` database created by the runner. `npm run test:e2e:all` runs everything on PostgreSQL, MySQL and SQL Server (start the three containers first: `docker compose --profile mysql --profile mssql up -d`).

## Production checklist

See [`../docs/build/go-live.md`](../docs/build/go-live.md).
