# Go live

A checklist for production. Each line says what to do, why, and how to check it. Do not read your `.env` values aloud or paste them in chat: check by starting the app, or by the commands shown.

## The API refuses to start

With `NODE_ENV=production`, the API stops at start-up and prints the setting that is wrong (`src/config/env.ts`, `src/config/identity-env.ts`) when:

- A secret still looks like a placeholder. Checked: `JWT_ACCESS_SECRET`, `MFA_ENCRYPTION_KEY`, `OTP_PEPPER`, `METRICS_TOKEN`, `DB_PASSWORD`, `DB_REPLICA_PASSWORD`, `REDIS_URL`, `CONFIG_MASTER_KEY`, `SEED_ADMIN_PASSWORD`, `SEED_DEV_PASSWORD`, and every secret in `REQUEST_SIGNING_KEYS`. A value counts as a placeholder when it contains `change-me`, `dev_password`, `not-for-production` or `replace-me`, or starts with `password` or `secret`.
- `NOTIFICATIONS_STORE_CONTENT=true`: it keeps codes and reset links as readable text.
- `OTP_LIMITS_ENABLED=false`: the code limits must stay on.
- `SSO_ISSUER` is not `https`.
- A passkey address is plain `http` (only `localhost` is allowed).

The web server refuses to start in production without `NUXT_APP_ORIGINS`, without the signing key (`NUXT_API_SIGNING_KEY_ID`, `NUXT_API_SIGNING_KEY`), without both Turnstile keys, or with a `NUXT_SESSION_PASSWORD` that starts with `change-me`, `password` or `secret` (`web-boilerplate/server/utils/env.ts`).

Do not rely only on this. The check looks at the text of a value, not at how strong it is. It does not see the Turnstile test keys, a wrong address or a missing proxy setting.

Run these once to see the checks work: set `NODE_ENV=production` and start the API with the example `.env`. It must refuse.

## Secrets

- [ ] **New random values** for `JWT_ACCESS_SECRET`, `MFA_ENCRYPTION_KEY`, `OTP_PEPPER`, `METRICS_TOKEN`, `NUXT_SESSION_PASSWORD`. Why: a public secret lets anyone forge sign-ins. Check: the API starts in production. Make one with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.
- [ ] **Keep them in a secret manager**, not in git. Why: a leaked file leaks every account. Check: `.env` files are not in your repository.
- [ ] **Do not change `MFA_ENCRYPTION_KEY` later.** Why: saved authenticator secrets become unreadable. Check: it is the value you used for the first seed.
- [ ] **`REQUEST_SIGNING_KEYS` with a random secret**, the same `kid` and secret in `NUXT_API_SIGNING_KEY_ID` and `NUXT_API_SIGNING_KEY`. Why: it keeps scripts and bots away from the API. Check: sign in on the web app; a `curl` to the API without a signature answers `401`.
- [ ] **Single sign-on (only if you use it):** a signing key from `node scripts/generate-sso-key.mjs` in `SSO_SIGNING_KEYS`. Why: apps check the `id_token` with it. Check: `GET <issuer>/oauth2/jwks` lists the key.

## Addresses and TLS

- [ ] **`WEB_BASE_URL`, `NUXT_APP_ORIGINS` and `NUXT_API_BASE_URL` are your real https addresses.** Why: they go in email links, and the web app accepts requests only from its listed origins. Check: open a reset link from a real email.
- [ ] **TLS ends at a proxy in front**, and the proxy overwrites `X-Forwarded-For`. Why: the session cookie is `Secure` in production. Check: the sign-in page works over https and shows no cookie error.
- [ ] **`TRUST_PROXY` (API, a number) and `NUXT_TRUST_PROXY=true` (web)** when a proxy is in front. Why: rate limits and device checks need the real client address. Default for `TRUST_PROXY` is `0`. Check: sessions list shows a real address, not the proxy's.
- [ ] **`CORS_ORIGINS`** lists only your own front ends. Why: other sites must not call the API from a browser. Check: the value has no wildcard.
- [ ] **The API is on a private network.** Why: signing is not a substitute for network isolation. Check: open the API's port from outside; it must not answer. (Exception: you chose `SSO_DIRECT_API_ACCESS=true` on purpose: see [Connect your app](connect-your-app.md#c-call-the-api-from-your-server).)
- [ ] **`/docs` and `/api/metrics` are not public.** Why: they show every route and your numbers. Check: both fail from outside. `/docs` is off by default in production. `/api/metrics` is off unless `METRICS_TOKEN` is set.
- [ ] **`RESPONSE_ENCRYPTION=required`** (and the web server not looser). Why: bodies stay encrypted on top of TLS. Check: the sign-in works; a call without `X-Response-Key` answers `400`.
- [ ] **`WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGINS`** when the web app is on more than one domain. Why: changing the domain later stops every saved passkey. Check: register a passkey and sign in with it.

## Database

- [ ] **`DB_SSL=true`** with a verified certificate. Keep `DB_SSL_REJECT_UNAUTHORIZED` at its default `true`. Why: the database password and data cross the network. Check: the API starts with the setting on.
- [ ] **A database user with only the rights the app needs.** Run migrations with a privileged user, for example from CI. Why: a bug or an injection then cannot drop tables. Check: `npm run migration:run` with the app's user fails; with the privileged user it works. `DB_MIGRATIONS_RUN` is `false` by default.
- [ ] **Migrations run**, then the API started. Check: `GET /api/health/ready` answers OK. Choose and set up the database first: [Choose your database](choose-your-database.md).

## Email and text messages

- [ ] **`EMAIL_PROVIDER` is `resend` or `sendgrid`** with its key, and `EMAIL_FROM` is an address you own. Why: `outbox` only stores messages, so nobody gets a code. Check: request a password reset for a real address.
- [ ] **`SMS_PROVIDERS` is `semaphore` or `twilio`** with its keys, and `SMS_ALLOWED_COUNTRIES` is right for you (default `PH`). Why: same as above, and it limits cost. Check: add a phone number and receive the code.
- [ ] **`NOTIFICATIONS_STORE_CONTENT=false`.** Why: the API refuses to start otherwise. Check: start the API.
- [ ] **A Redis for the message queue (recommended, optional):** `REDIS_URL` with a password or `rediss://`. Why: requests then never wait for an email or text provider, and retries survive a restart. Without it messages are sent as before. In production the API refuses a Redis on another machine without a password or TLS (`REDIS_ALLOW_INSECURE=true` accepts a private network) and refuses the development password. Use `maxmemory-policy noeviction` and append-only persistence. Check: `GET /api/health/ready` shows `notification_queue` as `up`. Details: [Message queue](queue.md).

## Sign-in

- [ ] **Real Cloudflare Turnstile keys** (`NUXT_PUBLIC_TURNSTILE_SITE_KEY`, `NUXT_TURNSTILE_SECRET_KEY`). Why: the test keys in the examples accept anything. Check: they are not the ones from `web-boilerplate/.env.example`.
- [ ] **`OTP_LIMITS_ENABLED=true`.** Why: it limits code attempts and text messages. The API refuses to start otherwise.
- [ ] **Policies that fit you are on**, for example `require-mfa-for-sensitive-user-actions`. Why: sensitive actions then ask for a second step. Check: in the dashboard, use the policy simulator.
- [ ] **Google and Facebook (only if used):** the redirect addresses are your https ones: see [Google and Facebook](google-and-facebook.md).

## Logs and records

- [ ] **Retention is what you need** (Settings). Defaults: audit trail 365 days, audit logs and request logs 90 days. Why: law or policy may need more. Check: `AUDIT_LOG_RETENTION_DAYS` and `AUDIT_TRAIL_RETENTION_DAYS` are `0` (forever) or 90 to 3650, or the API refuses to start.
- [ ] **Logs go to JSON** (the default in production, `LOG_JSON`) and you collect them. Why: you need them after an incident. Check: your log tool shows a sign-in with its request id.
- [ ] **Log files have a place to live** (`LOG_FILE_ENABLED`, `LOG_DIR`, `NUXT_LOG_DIR`). Defaults: parts of 10 MB, 14 days, 500 MB in total. Why: they are how you read an incident, and they must not fill the disk. In Docker, mount a volume on the folder or turn the files off and collect the console. Check: after a request, `logs/api-http-DATE.1.log` has a line with its request id. Details: [Log files](logs.md).
- [ ] **`METRICS_TOKEN` is set** if you scrape metrics. Check: `/api/metrics` without the token is refused.

## First accounts

- [ ] **Run `npm run setup`** (or `npm run migration:run` and `npm run seed`) in `api-boilerplate` with a strong, unique `SEED_ADMIN_PASSWORD`. Why: it makes the first super admin. Check: sign in with `SEED_ADMIN_EMAIL`. If you will use the system tools, also set `SEED_DEV_EMAIL` and `SEED_DEV_PASSWORD` first: only a developer account can open them, not the super admin.
- [ ] **Then remove `SEED_ADMIN_*` and `SEED_DEV_*` from the environment**. Why: no password should sit in settings. Check: those names are not in your production settings.
- [ ] **Set up the super admin's second factor.** Why: this account manages every person, role and setting. Check: sign out and in again; a second step is asked.
- [ ] **System console off**: `SYSTEM_CONSOLE_ENABLED=false` (default). If you need it, set `CONFIG_MASTER_KEY`, `SYSTEM_CONSOLE_IP_ALLOWLIST` and, only when a process manager restarts the app, `RESTART_SUPERVISED`. Why: it can change settings and restart servers. The API refuses to start if it is on without `CONFIG_MASTER_KEY`.

## Last check

1. Start both apps in production mode.
2. Sign in, set up a second factor, sign out.
3. Reset a password with a real email.

The full lists are in [`api-boilerplate/README.md`](../../api-boilerplate/README.md#production-checklist) and [`web-boilerplate/README.md`](../../web-boilerplate/README.md#deploying).
