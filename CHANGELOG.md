# Changelog

All notable changes to this project are listed here, newest first.

The API and the web app share one version number. Versions follow [Semantic Versioning](https://semver.org):

- **Major** (2.0.0): something existing stops working the old way, and upgrading needs changes on your side.
- **Minor** (1.1.0): new features; existing ones keep working.
- **Patch** (1.0.1): fixes only.

Add each change under **Unreleased** as part of the work itself, in one of these groups: Added, Changed, Deprecated, Removed, Fixed, Security, Upgrade notes. To cut a release, run `node scripts/release.mjs <major|minor|patch|x.y.z>`.

## [Unreleased]

## [1.0.0] - 2026-12-16

### Added

**Getting started**

- `node scripts/setup.mjs` and `node scripts/dev.mjs` set up and run the whole project on Windows, macOS and Linux, and developer pages in `docs/build/` (set up, how it works, a tested first-feature tutorial, connecting an app, going live).
- Choose the database with one option: `node scripts/setup.mjs --db mysql` or `--db mssql` (PostgreSQL without it). PostgreSQL and MySQL get a read replica by themselves; `--no-replica` leaves it out. See `docs/build/choose-your-database.md`.

**Signing in**

- Sign in with email and password, with a Cloudflare Turnstile bot check.
- Passkeys: sign in with a fingerprint, face or security key with nothing typed, and use a passkey as a second factor and for step-up. Add, name, rename and remove them in Profile & security.
- Google and Facebook sign-in, with linking and unlinking from the profile. Accounts are never linked automatically.
- Self sign-up with admin approval and role assignment, a welcome email and SMS, and email verification.
- Forgot password and reset.
- Account recovery when every verification method is lost, approved by an admin. When a check is required and a person has no other way to pass it, a code to their verified email is offered, at sign-in and for sensitive actions.

**Verification and account safety**

- Two-step verification by SMS (Semaphore, Twilio), email (Resend, SendGrid), authenticator app, backup codes and passkeys. There are two contexts, sign-in (`login`) and sensitive actions (`sensitive`), each with its own organization policy and its own method order per person. A person who saved no order follows the organization's order. Other ways to verify are offered when a code is slow to arrive.
- Extra verification before sensitive actions (step-up).
- Approve on another device: a new sign-in shows its browser, system, place, IP and time on a device that is already signed in, with a number to pick and Approve, Deny and Block device; the 6-digit code shown there can be typed instead. It works for sign-in and step-up, is on by default, and can be switched off with the feature switch `mfa.approve`.
- The approval says what it is for: ending a session, changing a password or a system setting shows "Is this you? Someone on {device} wants to: {action}" instead of "Is this you signing in?", also in the step-up window, the notifications and the audit trail.
- In-app authenticator: switch it on in Profile & security and a shield icon next to the notification bell shows a 6-digit code that changes every 30 seconds. It signs you in on another device or confirms something another session asked for, never the session that shows it. Turning it on needs a verification code; the feature switch is `mfa.inapp`.
- Trusted devices: skip the sign-in code on a device for a set number of days (7 by default).
- Devices: browser, system and approximate location for each; rename, stop trusting, block and remove. A blocked device cannot sign in, even with the right password.
- Active sessions, live: active, idle, offline or ended, with browser, IP and location. End one, or every other one. Admins see and end the sessions of the people they manage.
- New-device sign-in alerts by email, which people can turn off when the organization allows it.

**Notifications and email**

- In-app notifications with a bell, accurate unread counts, details, read and unread, archive, permanent delete, bulk actions and keyboard shortcuts. People choose how they hear about things: in the app, by email or by text message.
- Emails and texts go through a Redis queue when `REDIS_URL` is set (`node scripts/setup.mjs` starts one for development; `--no-redis` leaves it out). A request returns as soon as the message is stored and queued, one-time codes included; a code that is not delivered before it expires is never sent. Codes go first, then security alerts, then everything else, with a limit per channel. Without Redis, or while it is down, messages are sent as before. A separate worker can run with `npm run start:worker`. See `docs/build/queue.md`. Needs `bullmq` and `ioredis`.
- One clean design for every email, matching the app, with your own name, color and logo (`EMAIL_BRAND_NAME`, `EMAIL_BRAND_COLOR`, `EMAIL_LOGO_URL`), and a preview of all of them (`npm run email:preview`).

**Audit and retention**

- A readable **Audit trail**: "Juan Dela Cruz updated Maria Santos's account: Department Sales → Marketing", with who, when, from where and the before and after of every changed field, grouped by day, with filters by person, kind of change, what happened, result and dates. Changes to users, roles, access policies, settings, feature switches, connected apps, devices, sessions, system settings and planned activities all record what they changed, and keep the name of the person or thing as it was at the time. Secrets only show as "changed". Fields that did not change are not listed, and a sign-up entry names the new person. API: `GET /audit-trail/changes` and `GET /audit-trail/filters`; see `api-boilerplate/docs/audit.md`.
- **Audit logs** (the raw events: sign-ins, verification steps, devices and the same changes with their details) and **Request logs** (every HTTP request, for the web app and Grafana), each on its own page.
- Settings, **Data retention**: how long the audit trail (365 days by default) and the audit logs and request logs (90 days by default) are kept, from 90 to 3650 days or forever. Changing it needs a recent verification and is recorded in the audit trail. `AUDIT_LOG_RETENTION_DAYS` and `AUDIT_TRAIL_RETENTION_DAYS` are the defaults, and each is 0 or at least 90. Old entries are deleted in batches by one server at a time, and never when they are newer than 90 days. The audit pages say how long entries are kept.

**Access and administration**

- User management with roles (RBAC), permissions (PBAC) and allow/deny policies with conditions (ABAC), a policy simulator, and an assignable-roles list so a user can only give out roles below their own level.
- Access policies and role limits are made by choosing from lists: ready-made rules (office hours, office network, two-step verification, own department), the whole rule in one plain sentence, and a text version for developers. Permissions and details that developers add to the API appear by themselves. Days and times follow the organization's time zone (`env.localHour`, `env.localDay`).
- Settings: feature switches (sign-up, forgot password, each sign-in and code method, single sign-on), maintenance mode with a message and allowed roles, the verification policy and sign-up rules. Every change is audited and applies within seconds.
- Seeded `developer` role and an optional developer account (`SEED_DEV_EMAIL`, `SEED_DEV_PASSWORD`).
- Single sign-on for other apps: the web app is an OpenID Connect provider (authorization code with PKCE, refresh tokens, ES256 `id_token`, userinfo, revocation, logout). Apps are registered on the **Single sign-on** page, and `node scripts/sso-test-client.mjs` tries the whole flow locally. Sessions of apps say which app they belong to ("Signed in to <app>") in Profile and the admin user view. See `api-boilerplate/docs/sso.md`.
- Apps signed in through single sign-on can plug into the core: they can ask a person to "confirm it is you" with their own token, and the dashboard shows "<app name> asks you to confirm: <what>" next to the approval; with the `notifications` scope they can put plain, app-labelled messages in the notification bell (category `app`, never critical, rate-limited). `examples/sso-sample-app`, outside the core and with no dependencies, shows both.

**Operations**

- Log files: the API and the web server write JSON lines to `logs/`, split by day (in the server's time zone) and by size (`LOG_FILE_MAX_MB`), with separate files for warnings and errors and, in the API, for HTTP requests. Old files are deleted after `LOG_FILE_RETENTION_DAYS` and under a total cap (`LOG_FILE_MAX_TOTAL_MB`). Secrets are removed from every line. See `docs/build/logs.md`.
- System console for the `developer` role only (a super admin cannot open it), off by default (`SYSTEM_CONSOLE_ENABLED`): change settings that otherwise live in the ENV files, with history, old and new values, restore, optional second approval, write-only encrypted secrets, and graceful restarts of one or every server.
- Planned activities: schedule a restart, maintenance, feature downtime or notice, and everyone is told in plain words beforehand, with reminders, by in-app notice, email, text message and a banner. The System console has upcoming and past lists, a form with a live preview of what people will read, cancel with a reason, and approval when a second person is needed. The status banner shows the API's own wording and the time in the activity's time zone.
- Read replicas for PostgreSQL, MySQL and SQL Server (`DB_READ_REPLICAS`), used for lists and reports, with automatic fall-back to the main database.
- Runs on PostgreSQL, MySQL or SQL Server with the same code and migrations for each; Swagger documentation for every endpoint.
- Skeleton placeholders while pages load, pages that open at once, protection against double submits, and a clear message with automatic recovery when the connection drops.
- A "What's new" page with a version label at the bottom of the sidebar and a "New" dot until it is opened.

**For developers**

- `npm run dev:inbox` in `api-boilerplate` shows the codes and links that would be emailed or texted, while developing.
- `npm run email:preview` in `api-boilerplate` writes every email, with your branding, to one HTML file.
- `node scripts/env-organize.mjs` puts every `.env` and `.env.example` in the same grouped order without changing a value (`--check` for CI).
- One version number and this changelog for both projects, with `scripts/release.mjs`.
- `AGENTS.md`: what an AI coding assistant reads before it changes the project: how a request travels, the rules, the flows that must not change, and how to check its work. `node scripts/check-docs.mjs` checks that every file, command and name it mentions exists, and every link in the documentation.
- A guide for using the API as a secure gateway in front of microservices (`docs/build/api-gateway.md`).

**Documentation**

- A documentation home in `docs/` with a plain-language guide for owners, everyday users and administrators (`docs/guide/`, with screenshots), next to the technical references.

### Changed

- The raw event list is the **Audit logs** page (`/audit-logs`), the request log page is **Request logs** (`/request-logs`) and `/audit-trail` is the readable trail. Old links that carry the filters of an older page go to the page that has them. The dashboard's recent activity reads in plain words.

### Security

- API responses are encrypted with short-lived, rotating keys.
- Requests from the web server to the API are signed, and replayed requests are refused.
- The browser talks to the web server through a single encrypted endpoint and never receives API tokens.
- Encrypted messages are padded to fixed sizes, so their length reveals less about their content.
- Only the super admin role can manage roles, permissions and policies by default.
- The API refuses to start in production with placeholder secrets or passwords, with stored message contents, or with code limits switched off.
- The first passkey, authenticator, phone number or email change asks for a code sent to the person's verified email.
- Wrong codes are counted before they are checked, so guesses sent at the same moment cannot get past the account lock.
- After a password reset by email, email is not offered as the second check for 7 days to someone who has a stronger method.
- An app signed in through single sign-on can never do the core's own sensitive actions, and disabling it or taking a scope away ends its sessions at once.
- Sign-up, forgot password and recovery answer the same way whether or not an account exists.
- Codes and tokens are stored hashed, used once, expire quickly and are limited per user, address and network. SMS codes are limited per hour and per day, with a budget for the whole service. Email sign-in codes only have a 60-second wait between them; confirming a new email address is still limited.
- Changing or resetting a password, signing out everywhere, suspension and an MFA reset end every session and every device trust.
- Ending a session stops its access token within seconds on every server.
- Messages shown to people never contain ids, codes or technical details.
- Single sign-on: exact redirect URI match, PKCE required for every app, one-time 60-second codes (reusing one ends its session), client secrets stored hashed and shown once, refresh tokens bound to their app, and step-up to register an app, rotate its secret or remove it.
- Approve on another device needs another open session that passed a second factor (or sits on a trusted device), was seen in the last 5 minutes and is on a different device; the code is derived on the server and only stored hashed, a wrong number denies the request, a denied or blocked sign-in cannot be asked again, and requests are limited per person and per address.
- A passkey answer is checked against the domain, the challenge and a rising counter; a challenge works once and ends after 2 minutes.

### Upgrade notes

- Run `npm run migration:run` in `api-boilerplate`, and `npm run seed` again if the database was seeded before, to get the newest role permissions.
- Single sign-on stays off until `SSO_ISSUER` and `SSO_SIGNING_KEYS` are set (`node scripts/generate-sso-key.mjs`).
- Set `AUDIT_TRAIL_RETENTION_DAYS` if the audit trail should not be deleted after a year (0 keeps it forever). A database that already holds older changes loses those past the retention at the first purge, so set the retention in Settings before upgrading if that is not wanted.
- If `AUDIT_LOG_RETENTION_DAYS` is set between 1 and 89, raise it to 90 or more (or 0), or the API will not start.
