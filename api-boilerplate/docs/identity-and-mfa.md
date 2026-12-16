# Identity, MFA and notifications (v1 spec)

Shared contract for the API (`api-boilerplate`) and the web app (`web-boilerplate`). It covers:

- self sign-up with admin approval
- social login (Google, Facebook)
- password reset and account recovery
- passkeys
- multi-method MFA with per-context preferences and fallback, including approving a sign-in or an action on another device
- step-up checks for sensitive actions (changing a password, ending sessions, system changes and the like)
- known devices and new-device alerts
- email and SMS notifications
- organization and user settings

The API is the source of truth. The web app's server (BFF) is its only caller, through signed requests (`docs/request-signing.md`).

## Principles

- **No account enumeration.** Sign-up, forgot-password and recovery requests always answer `202` with the same body, whether or not the email exists. The real outcome goes to the inbox.
- **Secrets are stored hashed.** OTP codes use HMAC-SHA256 with `OTP_PEPPER`. Reset and verification tokens use SHA-256 of 32 random bytes. Comparisons are constant-time.
- **Every code and token is single-use, short-lived and attempt-limited.** Each one is bound to its user and purpose.
- **Changing credentials revokes sessions.** A password reset, an MFA reset or a credential change revokes all sessions (`sessions_valid_after`) and notifies the user.
- **SMS-pumping protection.** SMS goes only to countries in `SMS_ALLOWED_COUNTRIES` (default `PH`). SMS sends are rate-limited per user, per destination and per IP, with a resend wait that grows from 60 s to 15 min, plus an hourly budget for the whole service. Email sign-in and step-up codes have no send limit, only a 60 s wait, and never count toward the SMS limits; confirming a new email address stays limited because the code goes to a typed-in address. Wrong codes are limited on every channel.
- **Audit trail.** Every security event is recorded: approvals, links and unlinks, resets, MFA changes, new devices, recovery.
- **Same policy for social login.** Social login never skips MFA or approval: it ends in the same login pipeline as a password.

## Data model

Plain portable columns only: JSON is stored as text. There is one migration per dialect (postgres, mysql, mssql).

### `users` (new columns)

| Column | Type | Notes |
| --- | --- | --- |
| `phone` | varchar(20) null | E.164; unique when not null. Deleting or rejecting a user nulls it (and `phone_verified_at`), so the number can be used again |
| `phone_verified_at` | datetime null | |
| `email_verified_at` | datetime null | Admin-created users count as verified |
| `signup_source` | varchar(20) | `admin`, `self` or `social` |
| `approved_by_id` | uuid null | |
| `approved_at` | datetime null | |

`status` already has `pending`. A self sign-up stays `pending`, with no roles, until it is approved.

### New tables

| Table | Purpose and key columns |
| --- | --- |
| `user_identities` | Linked social accounts. `id`, `user_id`, `provider` (`google` or `facebook`), `subject`, `email`, `email_verified`, `created_at`, `last_used_at`. Unique on (`provider`, `subject`). |
| `oauth_states` | Pending OAuth flows. `id`, `state_hash`, `provider`, `code_verifier` (AES-256-GCM with the MFA key), `nonce`, `redirect_uri`, `intent` (`login` or `link`), `user_id` null, `expires_at` (10 min), `used_at`. |
| `otp_challenges` | `id`, `user_id`, `purpose` (`login`, `step_up`, `verify_phone`, `verify_email`), `context` null (`login` or `sensitive`), `channel` (`sms` or `email`), `destination_hash`, `code_hash`, `attempts`, `max_attempts` (5), `sent_count`, `last_sent_at`, `expires_at` (5 min), `consumed_at`, `created_at`. |
| `mfa_sessions` | Half-finished logins and step-ups after the first factor. `id`, `token_hash`, `user_id`, `kind` (`login` or `step_up`), `context`, `device_id_hash`, `ip`, `user_agent`, `attempts`, `expires_at` (5 min), `completed_at`. |
| `password_reset_tokens` | `id`, `user_id`, `token_hash`, `expires_at` (30 min), `used_at`, `requested_ip`, `created_at`. A new request invalidates the earlier ones. |
| `email_verification_tokens` | Same shape, 24 h lifetime. |
| `user_devices` | `id`, `user_id`, `device_id_hash`, `label` (parsed from the user agent), `last_ip`, `first_seen_at`, `last_seen_at`, `trusted_until` null, `revoked_at` null. |
| `user_security_settings` | `user_id` primary key, `mfa_preferences` (JSON text, see below), `new_device_alerts` (bool, default true), `updated_at`. |
| `app_settings` | `key` primary key, `value` (JSON text), `updated_by_id`, `updated_at`. |
| `notification_outbox` | `id`, `channel` (`email` or `sms`), `template`, `recipient`, `subject` null, `body` null, `payload` (JSON text), `status` (`pending`, `sent` or `failed`), `provider`, `attempts`, `last_error`, `created_at`, `sent_at`. `body` and `payload` are stored only when `NOTIFICATIONS_STORE_CONTENT=true` (dev). Production keeps metadata only, so no OTP codes are stored. |
| `account_recovery_requests` | `id`, `user_id`, `status` (`open`, `approved`, `rejected` or `expired`), `reason`, `requested_ip`, `decided_by_id`, `decided_at`, `created_at`. |

The existing `mfa_totp` and `mfa_recovery_codes` tables stay. They become the `totp` and `backup` methods.

## MFA methods and contexts

- **Methods:**
  - `sms`: code sent to a verified phone.
  - `email`: code sent to a verified email.
  - `totp`: an authenticator app.
  - `backup`: one of 10 single-use backup codes.
  - `passkey`: a passkey (see Passkeys below).
  - `approve`: "Approve on another device" (see below). It needs no setup, so it is never "enrolled" and never causes a challenge on its own.
  - `inapp`: "In-app authenticator" (see below). The person switches it on; like `approve` it is never "enrolled" and never causes a challenge on its own.
  - `push`: reserved for a future mobile app. It is never offered.
- **Contexts:** exactly two.
  - `login`: signing in.
  - `sensitive`: every important action: changing the password or account details, MFA changes, linking or unlinking a social account, ending sessions, system changes and other admin actions. Apps built on the boilerplate use `@RequireStepUp('sensitive')` for their own.
- **Organization policy** (`app_settings.security.mfa`, super_admin only):

  ```json
  { "contexts": {
      "login":       { "required": false, "allowedMethods": ["sms","email","totp","backup"] },
      "sensitive":   { "required": true,  "allowedMethods": ["sms","email","totp","backup"] } },
    "rememberDeviceDays": 7 }
  ```

  - `required: true` means a user with no usable method is told to enroll one. The exception is a verified email: when the check is required (sign-in or a sensitive action) and `email` is an allowed method, a code to the verified email is offered, so nobody is locked out.
  - On `login`, a user who has any method enrolled is always challenged. A verified email alone never makes sign-in ask for a code when sign-in verification is not required.
- **User preferences** (`user_security_settings.mfa_preferences`): an ordered fallback list per context, for example `{ "login": ["sms","email","totp","backup"], "sensitive": ["email","sms"] }`.
  - Only methods that are allowed by the organization and that the user can use are kept. The first one is the default.
  - With no order of their own, a person follows the organization's order as it is, filtered to what they can use. A verified email is part of that order.
  - A person who saved an order without `email` is not offered email, except when a check is required and nothing else works (see above).
  - Sending an empty list for a context in `PUT /auth/security-settings` removes the saved order, so the organization's order applies again.

## Flows

All endpoints are under `/api/v1`.

### Login with MFA

1. `POST /auth/login {email, password}`, with the header `X-Device-Id`. That header is a random id the BFF keeps in a long-lived httpOnly cookie. The API stores only its hash.
2. If no factor is needed: `200` TokenPair.
3. Otherwise: `401 {errorCode:"mfa_required", mfaToken, methods:[{type:"sms",target:"+63•••••4321"},{type:"email",target:"n•••@gmail.com"},{type:"totp"},{type:"backup"}]}`. `methods` follows the user's fallback order; `methods[0]` is the default.
   When the `login` context is required and nothing else works for the user, a code to the verified email is offered, as long as `email` is an allowed method. Without a verified, allowed email the answer is `403 mfa_method_unavailable`.
4. `POST /auth/mfa/challenge {mfaToken, method}`, for sms or email: sends a code and returns `{method, target, resendAfterSeconds, expiresInSeconds}`.
5. `POST /auth/mfa/verify {mfaToken, method, code}` returns `200` TokenPair.
   - Wrong codes count against both the challenge and the mfa session; the existing lockout rules also apply.
   - `rememberDevice: true` marks the device trusted for `rememberDeviceDays`, but only when that setting is above 0.
6. After any successful login from an unknown `X-Device-Id`, the API records the device. If the user's `new_device_alerts` and the organization switch `notifications.newDeviceAlerts` are both on, it emails "New sign-in to your account" with device, IP, time and a "this wasn't me" link to the reset flow.

The old `mfaCode` and `recoveryCode` fields on `/auth/login` are removed.

### Approve on another device

A sign-in (or a step-up) can be let through from a device where the person is already signed in.

- **When it is offered.** `resolve()` lists `approve` when the policy allows it for the context, `mfa.approve` is on, and another session of the user qualifies: open, not issued to an SSO app, seen in the last 5 minutes, on a different device (and, for a step-up, not the asking session), and itself verified with a second factor (`mfa_method` set) or opened on a trusted device. The signing-in device must send `X-Device-Id`: without it its own sessions cannot be told apart and it cannot be blocked, so the method is not offered (the safer choice).
- **Table `login_approvals`.** `id`, `user_id`, `mfa_session_id`, `kind` (`login` or `step_up`), `status` (`pending`, `approved`, `denied`, `blocked`, `expired`), `match_number` (10 to 99), `code_hash`, the requesting device (`device_id_hash`, `user_agent`, `ip`, `country`, `region`, `city`), `requester_session_id` (step-up), `decided_by_session_id`, `decided_at`, `created_at`, `expires_at` (2 minutes), `consumed_at`. The 6-digit code is not stored: it is derived from `OTP_PEPPER` and the request id (and shown only to the approving session), and only its keyed hash is kept, compared in constant time. A new request replaces the pending one of the same MFA session; an approved request works once.
- **Sign-in side** (public, `mfaToken` from the 401): `POST /auth/mfa/approve/start` returns `{number, expiresInSeconds, pollAfterSeconds}`; `POST /auth/mfa/approve/status {mfaToken, rememberDevice?}` is polled every 2 s and answers `{status, number?, expiresInSeconds?}`, or, once approved, finishes the login through `finishMfaLogin` and returns `{status:"approved", tokens}` (trust, new-device alert and the session behave as with any code). The 6-digit code goes to `POST /auth/mfa/verify` with `method:"approve"`, with the same attempt limit and lockout as other codes. Step-up uses `POST /auth/step-up/approve/start` and `/status` (authenticated), which return `stepUpToken` when approved.
- **Approving side** (signed in): `GET /auth/approvals/pending` returns `{items:[{id, kind, createdAt, expiresAt, device, ip, location, choices:[n,n,n], code}], serverTime}` (cached 2 s per user in a process, empty without reading the session while nothing is pending); `POST /auth/approvals/:id/approve {number}`, `/deny` and `/block`. Approve and Block read the answering session from the database (not the cache) and need it to qualify; a wrong number denies the request (`409 approval_number_mismatch`); another user's id answers `404`; a request that was answered or ran out answers `409 approval_closed`. Block creates the device row when it is new, blocks it through `DevicesService` and locks the half-finished sign-in (no method finishes it; the sign-in screen shows "blocked"). After a denial or a block the same sign-in cannot start another request (`409 approval_refused`).
- **Limits.** 6 requests per user and 30 per IP in 10 minutes (`429 rate_limited`); strict throttle on the start and answer routes, a looser one on the polling routes.
- **Audit and notifications.** `auth:approval-request`, `auth:approval-approve` (`via:"code"` when typed), `auth:approval-deny`, `auth:approval-block`, `auth:approval-expire`. Approve is an `info` notification; deny and block are `critical` and tell the person to change their password if it was not them. The notification describes the new sign-in (browser, IP, place), not the answering device. Blocking through a request does not also write the usual "You blocked a device" notification.
- **What a step-up is for.** The web app names the action when it asks for a check: `POST /auth/step-up/start {context, action?}` and `POST /auth/step-up/approve/start {mfaToken, action?}` take a key such as `sessions.revoke`, `auth.changePassword`, `users.delete` or `system.configChange` (the name of the web operation, one per route with `@RequireStepUp`; the list and the plain labels are in `src/auth/step-up-actions.ts`). Only a key on the list is stored (`login_approvals.action`, null for a sign-in); anything else, including free text, becomes "Make a sensitive change" and is never stored or shown. The pending list returns `action` and `actionLabel`, so the other device shows "Is this you? Someone on {device} wants to: {label}" (a sign-in keeps "Is this you signing in?"). The audit details of the request, the answer and the expiry carry `action` (`unknown` when it was not on the list) and `actionLabel`; the notifications read "You approved a request from {device}" and say what was asked. Blocking a request from a device that is already signed in also ends every session on it (`DevicesService.block`), and the text says so. A new route that needs a step-up needs an entry in the list.
- **Existing organizations.** The migration adds `approve` to the saved `allowedMethods` of every context (and removes it again on revert).

### In-app authenticator

A signed-in session can show a 6-digit code, like an authenticator app, that lets the person sign in on ANOTHER device or confirm an action asked for by ANOTHER session. A session can never confirm itself with the code it shows, so a stolen session cannot pass its own sensitive actions.

- **The code** is never stored and never a secret in the browser. It is `HMAC(key, user id, displaying session id, 30-second step)` reduced to 6 digits, with the key derived from `OTP_PEPPER` (`deriveKey(..., 'inapp-authenticator')`). `GET /auth/in-app-authenticator/code` returns `{code, expiresInSeconds, periodSeconds}`; it is rate limited, sends `Cache-Control: no-store`, answers 403 to an SSO app session, and the request log never holds a response body or the code. Only a session that may answer "approve on another device" can ask (open, not an app session, signed in with a second factor or on a trusted device).
- **Switch.** `PUT /auth/in-app-authenticator {enabled}` stores `user_security_settings.inapp_authenticator` (default off). Turning it on needs a step-up with `force` and `strict`: a real check even when the policy asks for none, and a person with nothing to verify with gets `mfa_method_unavailable` ("Set up a verification method"). Turning it off needs none. Both are audited (`auth:inapp-authenticator-on`, `auth:inapp-authenticator-off`) and notified. Neither works from an SSO app session. Account recovery (`MfaResetPort.resetAll`) switches it off. `GET /auth/security-settings` returns `inappAuthenticator: {enabled, available}`.
- **When it is offered** (`resolve()`): the person has it on, the policy allows `inapp` in the context, `mfa.inapp` is on, and another session that could show a code exists right now. It never counts as an enrolled method, never causes a challenge, never counts as the stronger method and never replaces the email fallback.
- **Checking** a typed code (`method: "inapp"` on `/auth/mfa/verify` and `/auth/step-up/verify`) goes through the same path as every other code (`runFactor`: lockout reserve and settle, 5 tries per session). It is compared in constant time with the code of each eligible session for the current and the previous step, at most 20 sessions. Eligible sessions are the ones that may answer an approval, except the asking session (step-up) and sessions on the same device as the sign-in (login; a sign-in without a device id has none).
- **A code works once.** The step is remembered per displaying session in `user_sessions.inapp_used_step` with a conditional `UPDATE ... WHERE inapp_used_step IS NULL OR inapp_used_step < :step`, so it holds with several API instances. An older step of that session is refused afterwards.
- **One entry in every list.** To a person both authenticators are the same thing; the in-app code only saves opening the phone. When both can be used, `mfa_required` and `POST /auth/step-up/start` return one entry, `{type: "totp", inApp: true}` (`offeredMethods`), and the dashboard shows one "Authenticator" in the method orders. The organization policy still stores both `totp` and `inapp`.
- **Either code works in it.** People do not tell the two authenticators apart, so `method: "totp"` also accepts a valid in-app code and `method: "inapp"` a valid authenticator app code, when that other method is allowed, switched on and set up for the person in that context (`mayUse` in `mfa-challenge.service.ts`). It stays one try with one set of limits, and the audit trail and the session record the method that was really used.
- **Not only for sign-in.** It is a normal verification method, so everything that asks for verification accepts it: every route with `@RequireStepUp`, also the ones you add, and an app signed in through single sign-on that asks "confirm it is you" (`/auth/step-up/*` with its own token). Nothing has to be built for it. The one limit stays: never the session that shows the code.
- **Existing organizations.** The migration adds `inapp` after `approve` in the saved `allowedMethods` of every context (and removes it again on revert).

### Step-up (`sensitive`)

- `POST /auth/step-up/start {context, action?}` returns `{stepUpToken: null}` if the policy needs nothing. Otherwise it returns `{mfaToken, methods}`. Send a code with `POST /auth/step-up/challenge` (sms or email) and finish with `POST /auth/step-up/verify`.
- The verified-email fallback applies here as well: when `sensitive` is required and the person has no other way, a code to their verified email is offered.
- `POST /auth/step-up/verify` returns `{stepUpToken, expiresInSeconds:300}`. The token is a short JWT bound to the user, the context and the current session.
- Protected endpoints declare `@RequireStepUp('sensitive')` and read the `X-Step-Up` header. Without a valid token they answer `403 {errorCode:"step_up_required", context}`.
- Endpoints that use it:
  - change-password
  - MFA enroll, confirm and disable, and backup-code regeneration
  - phone and email change
  - linking and unlinking social accounts
  - adding and removing passkeys, and unblocking a device
  - ending sessions (`DELETE /auth/sessions/:id` for another session, `POST /auth/sessions/revoke-others`, `DELETE /users/:id/sessions/:sid`)
  - `DELETE /users/:id` and `POST /users/:id/reset-password`
  - approving a recovery request, and changing retention
  - connected (SSO) apps: create, rotate the secret, delete
  - the System console and planned activities: every write and restart

### Sign-up with admin approval

- `POST /auth/signup {email, password, firstName, lastName, phone?}` always returns `202 {message:"Check your email"}`. It is gated by `signup.enabled` (default true).
  - **New email:** the user is created `pending` with no roles and gets a verification email. When the email is verified, admins holding `users:approve` are notified by email.
  - **Existing email:** the owner gets a "someone tried to create an account with your email" email.
- `POST /auth/email/verify {token}` marks the email verified.
- `GET /users?status=pending` is the approval queue.
- `POST /users/:id/approve {roleIds, department?}`:
  - **Permission:** needs `users:approve`, and role assignment goes through `assertCanAssign` (no escalation).
  - **Precondition:** the user's email must be verified.
  - **Result:** the user becomes `active` and gets the onboarding email plus an onboarding SMS if a phone is verified.
- `POST /users/:id/reject {reason?}` soft-deletes the user and emails them.
- A pending user who tries to log in gets the same message as for bad credentials.
- Seed changes:
  - `users:approve` is granted to `admin`.
  - `super_admin` holds `*`: everything except the system tools (`system:*`).
  - `settings:read` and `settings:update` go to super_admin only.

### Social login (Google OIDC, Facebook OAuth 2.0)

1. `POST /auth/oauth/:provider/start {redirectUri, intent}` returns `{authorizationUrl}`.
   - `redirectUri` must exactly match an entry in `OAUTH_REDIRECT_URIS`.
   - It uses PKCE S256, a 32-byte state stored hashed, and, for Google, an OIDC nonce.
   - `intent:"link"` needs an authenticated user and a step-up.
2. `POST /auth/oauth/:provider/callback {code, state}`:
   - The state is single-use and checked for expiry.
   - The code is exchanged server-side.
   - **Google:** verify the id_token signature against Google's JWKS (cached by `kid`, RS256), plus `iss`, `aud`, `exp`, `nonce`, `email_verified`.
   - **Facebook:** call Graph `/me?fields=id,email,first_name,last_name` with `appsecret_proof`.
3. Resolution:
   - **Known identity:** continue in the login pipeline, with MFA and the new-device alert exactly as for a password login. The same `mfa_required` response can come back.
   - **Unknown identity whose verified email matches an existing user:** never auto-link. Return `409 {errorCode:"link_required"}`. The user signs in normally, then links from their profile.
   - **Unknown identity, no user:** create a `pending` user with `signup_source:"social"`, the email verified only if the provider verified it, and no password. Return `202 {errorCode:"pending_approval"}`.
4. `GET /auth/identities` lists linked accounts. `DELETE /auth/identities/:id` unlinks one (step-up needed), and is refused if it would leave the user with no way to sign in.
5. Env: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`, `OAUTH_REDIRECT_URIS`. A provider with no credentials is disabled. `GET /auth/oauth/providers` lists the enabled ones.

### Password reset

- `POST /auth/password/forgot {email}` always returns `202`. For an active user it creates a token and emails `${WEB_BASE_URL}/reset-password#token=…` (a fragment, so it isn't sent to servers or logs). Limits: 3 per hour per email and 10 per hour per IP.
- `POST /auth/password/reset {token, newPassword}`:
  - **Check:** the token must be valid, unused and unexpired.
  - **Password:** the new password goes through the password policy.
  - **Revocations:** it revokes every session and every other reset token.
  - **Notification:** it sends "Your password was changed" by email, and by SMS if a phone is verified.
- MFA is still enforced at the next login.

### Account recovery (lost MFA)

- **Fallback methods first:** the login MFA prompt lists every enrolled method, including backup codes.
- **Nothing works:** `POST /auth/recovery/request {mfaToken, reason}` opens an `account_recovery_requests` row. It returns `202` and emails both the user and the admins who hold `users:reset-mfa`.
- **Admin review:**
  - `GET /users/recovery-requests` lists the requests.
  - `POST /users/recovery-requests/:id/approve` removes every MFA method and revokes sessions.
  - `POST /users/recovery-requests/:id/reject` declines it.
  - Approving needs step-up, the admin must outrank the user, and the action is audited.
  - The user is emailed and texted either way.
- A request expires after 7 days.

### Phone and email verification

- `POST /auth/phone {phone}` (step-up) sends an SMS code. `POST /auth/phone/verify {code}` confirms it and records `phone_verified_at`.
- `POST /auth/email/resend-verification` sends a new verification email.

### Devices and settings

- `GET /auth/devices` lists the user's devices as `{id, label, name, lastIp, firstSeenAt, lastSeenAt, trusted, trustedUntil, current}`. `label` is detected from the user agent, `name` is the one the user chose (null by default).
- `PATCH /auth/devices/:id {name}` renames one of the caller's own devices: the name is trimmed, 1 to 60 characters, without control characters; `null` goes back to the detected label. It answers with the device, `404` for any other user's or revoked device, and writes `auth:device-rename`. Sign-ins never overwrite the name.
- `DELETE /auth/devices/:id` revokes a device. That also untrusts it, clears its name and ends every session that was signed in from it (see Active sessions): its refresh tokens stop at once and its access tokens within the cache TTL.
- **Trusted devices.** After a sign-in code, `rememberDevice: true` trusts the device for `security.mfa.rememberDeviceDays` (default 7, 0 turns it off). `mfa_required` carries `rememberDeviceDays`, so the sign-in screen knows whether to offer it. Trust skips only the sign-in code; sensitive actions always ask. It ends when it runs out, when the organization shortens the period below what is left, on `DELETE /auth/devices/:id/trust`, and whenever every session is ended: password change or reset, sign-out everywhere, suspension, MFA reset. `revoke-others` keeps trust only in the device in use.
- **Blocked devices.** `POST /auth/devices/:id/block` ends the device's sessions and refuses its later sign-ins with `403 device_blocked`, after the password was right, so a stranger learns nothing. The device in use cannot be blocked (409), and a blocked device must be unblocked (`DELETE /auth/devices/:id/block`, step-up) before it can be removed. A device is recognised by the `X-Device-Id` cookie: someone who clears it looks like a new device, so this adds to the sign-in code and does not replace it.
- `GET /auth/security-settings` returns `{ preferences, ownOrder, newDeviceAlerts, notificationPreferences, enrolled, available, allowed, rememberDeviceDays, organization }`. `preferences` is the order that applies now for each context. `ownOrder` is `{ login, sensitive }` of booleans: `true` when the person saved an order of their own, `false` when they follow the organization's. `PUT /auth/security-settings` saves the user's changes (`preferences`, `newDeviceAlerts`, `notificationPreferences`); an empty list for a context returns it to the organization's order.
- **Email address change.** `POST /auth/email/change {email}` (step-up) sends a code to the new address and `POST /auth/email/change/verify` confirms it. Codes to a typed-in address are always limited.
- `GET /settings` and `PUT /settings` (super_admin) cover `security.mfa`, `signup` (`enabled`, `requireApproval`: true, `requireEmailVerification`: true) and `notifications` (`newDeviceAlerts`: true, `allowUserOptOut`: true, `onboardingSms`: true).
  - The values are validated with zod, cached, and invalidated on write.

## Notifications

- `NotificationsService.send({channel, to, template, data, userId?})` writes to `notification_outbox`, sends immediately, and retries with backoff from a background loop. OTP sends wait for the first attempt so the result can be reported.
- **With Redis (`REDIS_URL`)** `send()` writes the row, adds a job with the row id and returns: nothing waits for a provider, OTP codes included, so a later delivery failure never becomes a request error. Only refusals known at once (feature off, country not allowed, limits) answer at once. The row stays the source of truth; a worker claims it with a conditional update before it sends, and an OTP that is still undelivered 5 minutes after it was made is never sent. The job holds the content AES-256-GCM encrypted and bound to the row id. `sendMany()` adds a broadcast in bulk. See `docs/build/queue.md`.
- **Email providers:** `EMAIL_PROVIDER` = `resend`, `sendgrid` or `outbox` (dev: store only), plus `EMAIL_FROM`, `RESEND_API_KEY` and `SENDGRID_API_KEY`. Calls go over plain `fetch`, with no SDKs.
- **Email design:** every email shares one layout (`src/notifications/email-layout.ts`); the wording is in `templates.ts`. Set the branding with `EMAIL_BRAND_NAME`, `EMAIL_BRAND_COLOR` and `EMAIL_LOGO_URL`, and see all of them with `npm run email:preview`. To add an email, add its name and wording in `templates.ts`; it gets the design by itself.
- **SMS providers:** `SMS_PROVIDERS` is an ordered list from `semaphore`, `twilio` and `outbox`.
  - **Routing:** `+63` numbers go to Semaphore first; other countries go to Twilio; if a send fails, the next provider in the list is tried.
  - **Settings:** `SEMAPHORE_API_KEY`, `SEMAPHORE_SENDER_NAME`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`, `SMS_ALLOWED_COUNTRIES`.
- **Templates:** plain text plus minimal HTML, no remote images.
  - **Login and security codes:** `otp`
  - **Password:** `password-reset`, `password-changed`
  - **Sign-up:** `verify-email`, `signup-received-admin`, `signup-duplicate`
  - **Approval:** `account-approved` (onboarding), `account-rejected`
  - **Account security:** `new-device-login`, `mfa-changed`
  - **Recovery:** `recovery-request-admin`, `recovery-decision`
- **Dev outbox viewer:** `GET /dev/outbox` exists only when `NODE_ENV !== 'production'`, and only for super_admin. In production it isn't registered at all.

## In-app notifications

A per-user inbox (bell icon with unread count) for security and account events.

### Table `user_notifications`

`id`, `user_id`, `category` (`security`, `account`, `system` or `app`; `app` is for messages from apps that use single sign-on, see sso.md), `type`, `severity` (`info`, `warning` or `critical`), `title`, `body`, `data` (JSON text: request id, IP, device label, actor name; never secrets), `read_at` null, `created_at`.

Indexes: (`user_id`, `read_at`, `created_at`) and (`user_id`, `created_at`). Rows expire after `NOTIFICATIONS_RETENTION_DAYS` (default 180) through the existing hourly purge pattern.

### How events become notifications

`AuditService.record()` emits an internal event after it writes the audit row. `InAppNotificationsService` listens and maps audit actions to notifications for the affected user (`resourceType:"users"` with `resourceId`, or the actor for self-service events). No other service has to call it.

| Event (audit action) | Notification | Severity |
| --- | --- | --- |
| failed login on the account (`auth:login`, failure) | "Failed sign-in attempt" + IP and device. At most 1 per 15 min per user; later attempts in the window are counted into the same row. | warning |
| lockout | "Your account was locked after too many attempts" | critical |
| successful login from a new device | "New sign-in from {device}" | warning |
| successful login, known device | not notified (too noisy) | |
| password changed or reset | "Your password was changed" | critical |
| MFA enabled, method added or removed, backup codes regenerated | "Your sign-in security changed: {what}" | warning |
| MFA disabled or reset by an admin | "Two-step verification was turned off" | critical |
| roles changed (`users:assign-roles`, approval) | "Your roles changed: {added} / {removed}" + actor | warning |
| status changed (suspended or activated), sessions revoked by an admin | "Your account status changed" | critical |
| account approved | "Welcome! Your account was approved" | info |
| social account linked or unlinked | "{Provider} account linked / unlinked" | warning |
| phone or email changed or verified | "Your contact details changed" | warning |
| recovery request decided | "Your recovery request was {approved/rejected}" | critical |

Every security notification includes a "This wasn't me" action that leads to password reset and sign-out-everywhere. A user never sees another user's IP or details, only the actor's display name for admin actions.

### Details

Each notification has a short summary (`title`, `body`) for the list, plus a `details` object (JSON text) for the expanded view. `details` is built when the event happens, so it stays accurate if things change later. It holds:

- `occurredAt`, `requestId` (for support), and the audit-trail entry id (`auditId`).
- `device`: browser, OS and device type, parsed from the user agent. Plus `ip`, and an approximate location only if a geo lookup is configured; none by default.
- `actor`: who did it (display name and role), for admin actions. Never their email or IP.
- `changes`: before/after, where it applies. For example roles `{added:["manager"], removed:["user"]}`, MFA `{method:"sms", action:"removed"}`, status `{from:"active", to:"suspended"}`.
- `attempts`: for grouped failed-login notifications, the count, first and last time, and the last 5 attempts (time, IP, device).
- `actions`: the buttons the UI should offer, e.g. `["not-me", "review-devices", "review-security"]`.

`details` never holds secrets: no codes, tokens, password data, full phone numbers or full emails.

### Inbox states

- `read_at` null means unread.
- `archived_at` null means in the inbox, set means archived. Archiving also marks the notification read.
- Delete is permanent (a hard delete of the row). The audit-trail entry it came from is kept, so the security history survives. `critical` notifications can only be deleted after they've been read.

### Endpoints (the signed-in user's own inbox)

- **List:** `GET /notifications?box=inbox|archived|all&unread=true&category&severity&page&limit` returns summaries without `details`, newest first.
- **Detail:** `GET /notifications/:id` returns the notification with its full `details`. It doesn't mark it read; the client does that explicitly.
- **Counts:** `GET /notifications/counts` returns the unread and total counts (see Counts below). It is cheap enough to poll.
- **Read state:** `PATCH /notifications/:id {read: true|false}` marks one notification read or unread. `POST /notifications/read-all {category?}` marks them all read.
- **Archive:** `PATCH /notifications/:id {archived: true|false}` archives or restores one. `POST /notifications/archive-read` archives everything that's been read.
- **Delete:** `DELETE /notifications/:id` permanently deletes one (`409` if it's an unread critical). `POST /notifications/bulk {ids:[…≤100], action:"read"|"unread"|"archive"|"unarchive"|"delete"}` does the same in bulk, and the response lists the result for each id.
- Ownership is enforced in SQL (`user_id = actor`). Another user's id answers `404`.
- The table gets an `archived_at` column, and its index becomes (`user_id`, `archived_at`, `read_at`, `created_at`).

### Delivery preferences

`user_security_settings.notification_preferences` (JSON text) chooses the channels per category: `{ security: {inApp: true, email: true, sms: false}, account: {...} }`. In-app is always on for `critical`.

The organization switches `notifications.inApp`, `notifications.email` and `notifications.sms` cap what users can choose. Email and SMS copies go through `NotificationsService` with the same template system.

### Web

- A bell in the navbar with the unread count. The web server polls `counts` every 30 s through the batched, encrypted `/_rpc`, and only while the tab is visible.
- The bell only shows the badge (unread count, colored red when any are critical) and links to `/notifications`. There is no dropdown.
- Notifications page `/notifications` (UX and performance requirements):
  - **Layout:** a two-pane inbox on desktop (list on the left, detail on the right, a resizable split). On mobile the detail opens as a full-screen panel with back navigation. The selected item is in the URL (`/notifications?id=…`), so it can be shared, reloaded and navigated with back/forward.
  - **List:**
    - Grouped by day (Today, Yesterday, This week, Older).
    - Each row shows a severity icon, title, a one-line summary, a relative time (absolute on hover) and an unread dot.
    - Critical items get a colored left edge.
  - **Speed:**
    - The first page is server-rendered in SSR, so there's no spinner on first load.
    - Paging is cursor-based (keyset on `created_at`, `id`) with infinite scroll, and the list is virtualized once it passes 200 rows.
    - Skeleton rows appear while loading.
    - Details are cached per id, and hovering a row prefetches its details.
  - **Instant actions:**
    - Read/unread, archive and delete update the UI immediately (optimistic updates).
    - On failure they roll back and show an error toast with the request id.
    - Archive and delete get an **Undo** toast for 5 s. A permanent delete is only sent after the undo window, or right away when "Delete permanently" is confirmed.
  - **Keyboard:** `j`/`k` move between items, `Enter` opens, `u` toggles unread, `e` archives, `#` deletes (with a confirmation), `x` selects, `Shift+A` marks all read and `/` focuses the filter. A `?` sheet lists the shortcuts.
  - **Selection:** a checkbox per row, shift-click selects a range, and a select-all on the page. A bulk action bar appears when anything is selected, with a count.
  - **Filters:** chips for Unread, Category and Severity, plus Inbox / Archived / All tabs, all kept in the URL.
  - **Empty states:** for each tab and filter combination, with a clear-filters action.
  - **Accessibility:**
    - Proper roles (listbox/option or feed), visible focus, and screen-reader labels for severity and unread state.
    - The badge count is announced politely.
    - Contrast meets WCAG AA, and reduced-motion is respected.
  - **Freshness:**
    - The counts are polled every 30 s while the tab is visible, with a visibilitychange refetch.
    - New items appear as a "N new notifications" pill at the top instead of the list jumping.
    - Fetches pause when the tab is hidden.
- Counts:
  - **Shape:** `GET /notifications/counts` returns `{ inbox: { total, unread, bySeverity: {critical, warning, info}, byCategory: {security, account, system, app} }, archived: { total }, all: { total, unread } }`. Unread counts cover the inbox only; archived items are always read.
  - **Where they show:**
    - the bell badge: inbox unread, shown as "99+" above 99;
    - each tab: Inbox shows its unread count, Archived and All show their totals;
    - each filter chip;
    - the browser tab title, e.g. "(3) Notifications".
  - **Accuracy rules:**
    1. The server is the only source. Counts are computed with indexed `COUNT` queries in one round trip, inside the same transaction snapshot as any mutation.
    2. Every mutation (`PATCH`, `read-all`, `archive-read`, `DELETE`, `bulk`) returns `counts` alongside its result, and the client replaces its counts with them. An optimistic change to a count lasts only until that response arrives, and is reverted if the request fails.
    3. A grouped failed-login notification is one item, however many attempts it holds. Updating the group (a new attempt) makes it unread again without adding a second unread item.
    4. Mutations are idempotent: marking a read item read, or archiving an archived one, changes no count. Concurrent tabs can't double-count, because the server derives counts from row state, never from increments.
    5. Every open tab of the app shares counts over a `BroadcastChannel`. When the tab regains focus or reconnects after offline, counts are refetched.
    6. The 30 s poll refreshes counts when the tab is visible. If the server count differs from the one shown, the server wins. When new items arrived, the "N new" pill appears.
  - **Tests:**
    - **API:** counts after each action and bulk combination, plus concurrent read and archive of the same id.
    - **Web:** optimistic update then reconcile, rollback on failure, sync between two tabs, and the 99+ cap.
- API support for this: the list endpoint takes `cursor` and `limit` (max 50) and returns `{items, nextCursor}`. Cursors are opaque and signed so they can't be tampered with. Page numbers are not used.
  - **Tabs:** Inbox, Archived, All. Filters for unread, category and severity.
  - **Rows:** each expands into a detail panel showing when it happened, the device and IP, who did it, what changed (before/after), the grouped attempts, the request id with a copy button, and the action buttons.
  - **Row actions:** read/unread toggle, archive/restore, delete (with a confirmation saying it's permanent).
  - **Bulk:** select several rows to mark read, archive or delete them together.
  - **Shortcuts:** "Mark all read" and "Archive all read".
  - **Security actions:** "This wasn't me", plus links to review devices and security settings.

## Passkeys

Passkeys (WebAuthn, through `@simplewebauthn/server` and `@simplewebauthn/browser`) let a person sign in with a fingerprint, face, screen lock or security key, with no email or password typed. They are also a second factor (`passkey` in the MFA method lists) for the sign-in check and for step-up.

### Settings

| Variable | Default | |
| --- | --- | --- |
| `WEBAUTHN_RP_ID` | the host of `WEB_BASE_URL` | The domain a passkey is tied to. Changing it makes every saved passkey stop working. |
| `WEBAUTHN_RP_NAME` | `MFA_ISSUER` | The site name the device shows. |
| `WEBAUTHN_ORIGINS` | the origin of `WEB_BASE_URL` | Comma-separated origins (scheme, host, port) allowed to ask for a passkey. Each must be on the domain. |

Production refuses `http` origins other than `localhost`. The values come from the environment only, never from a request. Feature switches `auth.passkey` (sign in with a passkey) and `mfa.passkey` (second factor and step-up) are on by default; adding a passkey needs at least one of them. `passkey` is added to the saved allowed methods of every context by the migration, and to the defaults.

### Tables

`passkeys`: `id`, `user_id`, `credential_id` (unique), `user_handle` (opaque random value, the same for all passkeys of one person, never the email or the user id), `public_key` (COSE, base64url), `counter`, `transports`, `device_type`, `backed_up`, `name`, `created_at`, `last_used_at`. `passkey_challenges`: `id`, `purpose` (`register`, `login`, `mfa`, `step_up`), `binding`, `user_id`, `challenge`, `user_handle` (registration), `created_at`, `expires_at`.

### Rules

- **Challenges are stored on the server**, never trusted from the browser. A challenge lives 2 minutes and is spent by the first answer, right or wrong (`passkey_expired` afterwards). It is bound to what asked for it: the user session (adding a passkey), the half-finished sign-in or step-up (second factor), or a ticket (sign-in with no email). The ticket is kept by the web server and only its hash is stored.
- **Origin and domain** of every answer are checked against the settings above; a wrong one is refused (`passkey_invalid`) and the reason is audited (`origin`, `rp-id`, `challenge`, `signature`).
- **The counter** must rise. An answer that does not is refused (`passkey_cloned`, audited as `counter-regression`); an authenticator that always answers 0 is accepted. The counter moves only from the value that was checked, so two answers cannot both win.
- **User verification.** A passkey as a second factor or for step-up must be verified by the device (`passkey_not_verified` otherwise) and must be one of the person's own. A sign-in with a passkey that the device verified also satisfies the sign-in MFA policy; one that was not goes on like a password (`mfa_required` when a second factor is due).
- **One pipeline.** Sign-in ends in `LoginPipeline` like every first factor: blocked devices, maintenance, sessions, new-device alert and trusted devices behave the same. The session records `mfa_method: passkey`, so it can answer approvals of other devices.
- **Limits.** At most 20 passkeys per person; credential ids are unique across accounts; strict throttle on every route; wrong answers count toward the account lockout and, for a second factor, against the MFA session (5 tries).
- **Adding and removing need a step-up** (`passkeys.registerOptions`, `passkeys.remove`), even when the policy is relaxed, except for the first method of a person who has none. The last passkey of a person with no password and no linked social account cannot be removed (`409 last_sign_in_method`). Resetting two-step verification (account recovery) removes every passkey.
- **Audit and notifications:** `auth:passkey-add`, `auth:passkey-remove`, `auth:passkey-rename`; adding and removing notify the person.

### Routes

`GET /auth/passkeys`, `POST /auth/passkeys/register/options` and `/register/verify`, `PATCH` and `DELETE /auth/passkeys/:id`; public `POST /auth/passkey/options` and `/auth/passkey/login`; second factor `POST /auth/mfa/passkey/options` and `/verify`; step-up `POST /auth/step-up/passkey/options` and `/verify`. The web server (BFF) keeps the sign-in ticket in its encrypted session and forwards the answer; the API does all the checking.

## Active sessions

A session is one sign-in on one device: a refresh-token family. Users see their own sessions under Profile → Security. Admins see a user's sessions on that user's detail page.

### How a session is identified

- The access token claim `sid` is a random id chosen at sign-in. It is carried in the claims of every refresh token of the family, so each rotation keeps it.
- `user_sessions.id` is that `sid`. `family_id` is the id of the refresh-token family, which the token library generates itself and the application cannot choose. Both are unique.
- `did` (device hash) and `mfa_via` (the second factor) are read from the same claims. `auth_method` comes from the first factor, not from `amr`.
- Sessions that existed before the table did have no row. They keep working: the first refresh creates the row from the claims of the refresh token (`auth_method` `sso` when the first factor was social login, since the claims cannot tell Google from Facebook), and sign-out, device revocation and `revoke-others` create a row that is already ended when they find one missing.

### Table `user_sessions`

| Column | Notes |
| --- | --- |
| `id` | The `sid` claim of its access tokens |
| `user_id`, `family_id`, `device_id_hash` | `family_id` is unique |
| `user_agent`, `browser`, `os`, `device_type` | Parsed once at sign-in (desktop, mobile, tablet or other) |
| `ip_first`, `ip_last` | `ip_last` is refreshed with every write below |
| `country`, `region`, `city` | Approximate location of `ip_last`, null when unknown |
| `auth_method` | `password`, `google`, `facebook` (or `sso` for a session adopted from before the table), plus `mfa_method` |
| `created_at`, `last_seen_at` | `last_seen_at` is the latest heartbeat, request or refresh |
| `last_active_at` | The latest heartbeat that reported user input |
| `expires_at` | When the refresh token stops working unless it is rotated: moved on every refresh, never past the absolute family lifetime |
| `ended_at`, `end_reason` | `logout`, `revoked_by_user`, `revoked_by_admin`, `expired`, `password_changed`, `mfa_reset`, `refresh_reuse` or `suspended` |

Indexes: unique (`family_id`), (`user_id`, `ended_at`, `last_seen_at`) and (`last_seen_at`). `user_devices` gets a nullable `name` column for the device rename.

Ended sessions are kept for `SESSION_RETENTION_DAYS` (30) and then purged hourly.

### Status (derived, never stored)

| Status | Rule |
| --- | --- |
| `active` | Not ended, `last_seen_at` less than 90 s ago and `last_active_at` less than 5 min ago |
| `idle` | Not ended, `last_seen_at` less than 90 s ago, but no activity for 5 min or more |
| `offline` | Not ended, not seen for 90 s or more, refresh token still valid |
| `terminated` | `ended_at` is set; `endReason` says why |
| `expired` | `expires_at` has passed. The row is ended lazily (`ended_at = expires_at`, `end_reason = expired`) the next time the user's sessions are listed |

### Heartbeat and activity

- **Heartbeat:** while a tab is visible, the web app sends a heartbeat every 30 s through the batched `/_rpc`, carrying `{active: bool}`. `active` means there was pointer, keyboard or touch input since the last beat. A hidden tab sends nothing, so it ages to `offline`.
- **Writes:** the BFF forwards a heartbeat as `POST /auth/sessions/heartbeat`. Every authenticated API request also counts as "seen". Each process writes at most once per session every 15 s as a single indexed `UPDATE ... WHERE id = :sid AND ended_at IS NULL`; a heartbeat with `active: true` is throttled separately, so it is never lost behind an ordinary request. Write errors are logged and never fail a request.
- **Refresh:** a refresh counts as seen, stores the IP and moves `expires_at`.

### Ending a session

Every way of ending a session goes through `SessionsService`, which ends the row first (that stops the access tokens and any further refresh), then revokes the refresh-token family, and updates its cache in the same process.

| Event | `end_reason` |
| --- | --- |
| `POST /auth/logout`, `POST /auth/logout-all`, ending the current session | `logout` |
| `DELETE /auth/sessions/:id` for another session, `POST /auth/sessions/revoke-others`, `DELETE /auth/devices/:id` | `revoked_by_user` |
| `DELETE /users/:id/sessions` and `DELETE /users/:id/sessions/:sid` | `revoked_by_admin` |
| Password change, password reset (by the user or an administrator) | `password_changed` |
| Recovery request approved (MFA reset) | `mfa_reset` |
| A spent refresh token is presented again | `refresh_reuse` |
| User suspended, deleted or sign-up rejected | `suspended` |
| The refresh family ran out | `expired` |

How a terminated session stops working:

- **Access tokens.** `JwtAuthProvider` checks `sid` on every request and answers `401 {errorCode:"session_terminated"}`; the web app shows "You were signed out from another device". The check reads a small in-memory cache (`SESSION_CACHE_TTL_MS`, default 5000 ms, 0 turns it off). A live session is trusted for that long, an ended one is remembered for an hour. Ending a session in a process updates its cache at once.
- **Worst case across instances: `SESSION_CACHE_TTL_MS`** (5 s by default). Another instance may have answered "alive" just before the session ended and keeps that answer until its entry expires. After that every instance refuses the token. A token without a session id, or whose session has no row, is not checked.
- **Refresh tokens** stop at once, on every instance: the refresh reads the row and the revocation from the database.
- **User-wide events** (sign out everywhere, password change, suspension, MFA reset) also move `users.sessions_valid_after`, which is read on every request, so they take effect immediately everywhere, not after the cache TTL.
- A device revocation also ends sessions that were opened before the table existed, found through the `did` claim of their refresh tokens.

### Location

`GEOIP_PROVIDER` chooses the source. Location lookup never delays or fails a sign-in: the row is written first, a lookup that fails or times out leaves it empty, and nothing is retried on the request.

| Value | Source |
| --- | --- |
| `none` (default) | No lookup. Nothing leaves the server. |
| `cloudflare` | `CF-IPCountry`, `cf-region` and `cf-ipcity`, which the BFF forwards. They are trusted only on requests whose signature was verified (`REQUEST_SIGNING=required`); on any other request they are ignored. Placeholders such as `XX` and `T1` are dropped. |
| `ipinfo` | HTTPS lookup at ipinfo.io with `IPINFO_TOKEN` (3 s timeout), cached 24 h per IP (5 min after a failure), filled in after the row is written |

Private, loopback, link-local, CGNAT and documentation addresses are never sent anywhere and are shown as "Local network". Location is refreshed when the IP of a session changes. It is approximate and is shown to the owner and to administrators who may read the user, never to other users.

### Endpoints

All under `/api/v1`. Dates are ISO 8601 strings. The session object is:

```json
{ "id": "…", "userId": "…", "current": true,
  "status": "active | idle | offline | terminated | expired", "endReason": null,
  "label": "Chrome on Windows", "browser": "Chrome", "os": "Windows", "deviceType": "desktop | mobile | tablet | other",
  "ip": "203.0.113.7", "ipFirst": "203.0.113.7",
  "location": { "country": "PH", "countryName": "Philippines", "region": "Metro Manila", "city": "Manila", "label": "Manila, Metro Manila, Philippines" },
  "authMethod": "password | google | facebook | sso", "mfaMethod": "sms | email | totp | backup | passkey | approve | null",
  "createdAt": "…", "lastSeenAt": "…", "lastActiveAt": "…", "expiresAt": "…", "endedAt": null }
```

`location` is null when unknown and `{label: "Local network"}` for private addresses.

| Endpoint | Permission | Request | Response |
| --- | --- | --- | --- |
| `GET /auth/sessions` | any signed-in user | `?include=ended&cursor&limit` (1-50, default 20) | `200 {items, nextCursor, serverTime}`. The first page holds every open session (the current one first, then by `last_seen_at`), then, with `include=ended`, one page of sessions that ended in the retention window, newest first. With a `cursor` only ended sessions are returned. `nextCursor` is opaque, signed and bound to the user. |
| `POST /auth/sessions/heartbeat` | any signed-in user, called by the BFF | `{active: boolean}` | `204` |
| `DELETE /auth/sessions/:id` | own sessions | step-up `sensitive`, except for the current session | `204`; `404` when it is not an open session of the caller. Audited, the user is notified. |
| `POST /auth/sessions/revoke-others` | any signed-in user, step-up `sensitive` | none | `200 {revoked: number}`; `409 session_unknown` when the token has no session. Audited when something was ended, the user is notified. |
| `GET /users/:id/sessions` | `users:read` (ABAC scope applies: `404` outside it) | same query as above | `200`, same shape, with IP and location |
| `DELETE /users/:id/sessions/:sid` | `users:revoke-sessions`, step-up `sensitive`, the actor must outrank the user and cannot target themselves | none | `204`; `404` for a session that is not open or not theirs. Audited, the user is notified. |
| `DELETE /users/:id/sessions` | `users:manage-status` (unchanged) | none | `204`; ends every session |

`users:revoke-sessions` is granted to `admin` through `users:*` and to `manager` for its own department.

### Audit actions and notifications

| Audit action | When | In-app notification for the user |
| --- | --- | --- |
| `auth:session-revoke` | The user ended one of their sessions (`details`: `sessionId`, `device`, `current`) | "Signed out of {device}", info |
| `auth:sessions-revoke-others` | The user ended their other sessions (`count`) | "You signed out of your other sessions", warning |
| `users:revoke-session` | An administrator ended one session (`sessionId`, `device`) | "An administrator signed you out of {device}", warning, shows the administrator's name and role only |
| `users:revoke-sessions` | An administrator ended every session | existing |
| `auth:device-rename` | A device was renamed (`deviceId`, `label`, `from`, `to`) | none |
| `auth:refresh-token-reused` | existing; the session ends with `refresh_reuse` | existing |

### Web

Profile → Security → "Where you're signed in":

- **Cards:**
  - **Contents:** a browser/OS icon, "Chrome on Windows", the IP and the approximate location, "Signed in with Google + SMS", when it started, and last seen ("Active now", "Idle · 12 min", "Offline · 3 h", "Signed out · reason").
  - **Status dot:** green for active, amber for idle, grey for offline, red for terminated.
  - **Your session:** the current one is pinned and labelled "This device".
- **Live updates:** status refreshes every 15 s while the page is visible, and relative times tick without refetching (use `serverTime` to correct clock drift).
- **Actions:** "Sign out" on each card, "Sign out all other sessions", and terminated sessions behind a "Show signed-out sessions" toggle that loads `include=ended` and pages with `cursor`.
- **Admin:** the user detail page gets the same list with admin terminate actions.

## System console (runtime configuration and restarts)

Lets developers, and only them, change configuration and restart servers from the UI, with version history, diffs (with the previous values) and one-click restore, so a config fix doesn't need a redeploy. The env files are never rewritten: a change is stored as an override that is layered over the environment when the app boots.

### Guardrails

- **Off unless enabled.** It only exists when `SYSTEM_CONSOLE_ENABLED=true` is set in the real environment, which can't be changed from the console itself. Otherwise its routes aren't registered, no instance registers itself, and `system:config:read`, `system:config:write` and `system:restart` are left out of `GET /permissions`. The scheduled-activity routes stay (see below).
- **Access.** Permissions are `system:config:read`, `system:config:write`, `system:restart` and `system:schedule`. Only the `developer` role holds them (through `system:*`). The super admin's `*` does not reach them, and a super admin cannot put them in a role or an allow policy (`grantsAction` and `assertCanDelegate`). A super admin can still give the developer role to someone below their own level, never to themselves. Every write and restart needs step-up (`sensitive`). `SYSTEM_CONSOLE_IP_ALLOWLIST` (CIDRs, a bare IP counts as /32 or /128) limits the console to some addresses; the address is the one Express resolves with `TRUST_PROXY`, and a refusal is audited as `system:console-denied`.
- **Optional four-eyes approval.** `SYSTEM_CONFIG_APPROVALS=2` makes a change wait as `pending` until a second person with `system:config:write` approves it. Self-approval answers `403 self_approval`. A new proposal supersedes the pending one, and approval re-checks that the configuration has not moved since.
- **Bootstrap settings stay in the real environment** and are read-only (`bootstrap: true`): the database connection and `NODE_ENV`, host, port, `TRUST_PROXY`; `CONFIG_MASTER_KEY` and every `SYSTEM_*` and `RESTART_SUPERVISED` setting; the keys whose change locks everyone out or breaks stored data (`JWT_ACCESS_SECRET`, `JWT_ISSUER`, `JWT_AUDIENCE`, `MFA_ENCRYPTION_KEY`, `REQUEST_SIGNING*`, `RESPONSE_ENCRYPTION`, `SSO_ISSUER`, `SSO_SIGNING_KEYS`, `SSO_DIRECT_API_ACCESS`); `NOTIFICATIONS_STORE_CONTENT`; the seed accounts; `SCHEDULER_ENABLED`.
- **Secrets are write-only.**
  - **Storage:** AES-256-GCM, key derived with HKDF from `CONFIG_MASTER_KEY`, with the row (`service:key`) as additional data. Version snapshots are sealed the same way, so a restore can bring a secret back without anyone reading it.
  - **Display:** only a fingerprint (the first 8 hex characters of an HMAC) and, for values of 16 characters or more, the last 4 characters. A secret value is never returned, logged, audited, put in a notification, a diff, the history or an error message; validation messages about a secret are fixed text, and any secret value found in a message is removed.
  - **Rotating `CONFIG_MASTER_KEY`** is not supported; stored overrides that cannot be decrypted put the app in safe mode.
- **Validation.** A change is checked as a whole against the same zod schema as `src/config/env.ts` (production rules included: no placeholder secrets, `OTP_LIMITS_ENABLED` must stay on, and so on) with the key's type rules first. An invalid change is refused with `400 config_invalid` and `violations: [{key, message}]` before anything is saved. Values with control characters or over 4096 characters are refused.
- **Nothing runs a command.** No request carries a command, path or process name. A restart is a graceful self-exit.

### Registry

Each key is declared once in `src/system/config-registry.ts` with its `service` (`api` or `web`), `group` (Security, Auth, MFA, Notifications, Database pool, Throttling, Observability, Scheduling or Web), `type` (string, int, bool, enum, url, list or secret), `reload` (`hot` or `restart`), a description and whether it is `bootstrap`. A unit test fails when an environment key is not classified. Unknown keys can't be set.

- **Hot** (applied within 10 s through `RuntimeConfigService`): `SCHEDULE_DEFAULT_TIMEZONE`, `SCHEDULE_MISSED_GRACE_MINUTES`. Every other editable key is read at boot and needs a restart; it shows `restartRequired` until every online instance reports a config version that includes the change.
- **Secrets (editable):** `OTP_PEPPER`, `METRICS_TOKEN`, `RESEND_API_KEY`, `SENDGRID_API_KEY`, `SEMAPHORE_API_KEY`, `TWILIO_AUTH_TOKEN`, `GOOGLE_CLIENT_SECRET`, `FACEBOOK_APP_SECRET`, `IPINFO_TOKEN`; web: `turnstileSecretKey`.
- **Web keys** (`upstreamTimeoutMs`, `rateLimitPerMinute`, `loginRateLimitPerMinute`, `sessionMaxAgeSeconds`, `refreshGraceSeconds`, `appOrigins`, `forwardClientIp`, `turnstileSecretKey`) are validated one by one and stored; the web server loading them is not built yet.

### Data

| Table | Purpose and key columns |
| --- | --- |
| `config_versions` | One row per change set: `id`, `version` (incrementing per service, unique), `service`, `changes` (JSON `[{key, secret, from, to}]`; for secrets `from` and `to` are fingerprints), `reason`, `status` (`pending`, `applied`, `rejected`, `superseded`), `created_by_id`, `approved_by_id`, `created_at`, `applied_at`, `restored_from_version`, `snapshot_enc` (every override after this version, sealed). |
| `config_values` | The current override per (`service`, `key`): `value`, or `value_enc` for a secret, plus `fingerprint`, `last4` and the `version` that last changed it. The effective value is the override, else the environment, else the default. |
| `service_instances` | `id` (new for every process), `service`, `hostname`, `pid`, `version`, `config_version`, `started_at`, `last_seen_at`, `status` (`online`, `draining`, `restarting`, `offline`), `memory_mb`, `restart_requested_at`, `restart_mode`, `restart_request_id`. An instance not heard from for 3 heartbeats shows as `offline`; rows are deleted after 24 h. |

### Boot and safe mode

`src/main.ts` calls `applyBootConfig()` before the application modules are imported: it captures the real environment, reads `config_values` for `api`, decrypts the secrets, validates the result, and only then writes the overrides into `process.env`. It can never stop the app from booting:

- if the stored configuration is invalid, or cannot be decrypted, or cannot be read, the app boots on the real environment alone in **safe mode** and logs the keys (never the values) that are wrong;
- `SYSTEM_CONFIG_SAFE_MODE=true` in the real environment ignores every override on purpose (break-glass);
- missing tables (before the migration ran) mean no overrides.

`GET /system/status` reports `safeMode: {active, reason: requested | invalid | unreadable, keys}`. In safe mode the stored overrides are still shown and can be fixed or removed (`value: null`); the fix applies at the next restart.

### Restart

- **Self-exit model.** The app never runs a command. Each instance heartbeats into `service_instances` every `SYSTEM_HEARTBEAT_MS` and acts on a restart request found on its own row: readiness goes down (`/health/ready` answers 503), it stops accepting connections and finishes in-flight requests (up to `SYSTEM_DRAIN_TIMEOUT_MS`), marks itself `restarting`, closes its database pools and exits with code 0.
- **Modes.** `single` (one instance by id), `all` (every online instance at once) and `rolling` (oldest first, one at a time; the next waits until each one that left has been replaced by a new process that is online, and a rolling restart whose replacement doesn't return within `SYSTEM_ROLLING_TIMEOUT_MS` is stopped and audited as `system:restart-stalled`).
- **Who restarts it.** The process manager: Docker `restart: unless-stopped`, systemd `Restart=always`, PM2 or Kubernetes. Without `RESTART_SUPERVISED=true` a restart is refused with `409 restart_unsupervised` and a plain message (the server is not set up to start again after it stops), and `restart.available` is false.
- Only one restart can be under way (`409 restart_in_progress`); a request id makes asking again harmless.

#### Running under a supervisor

Set `RESTART_SUPERVISED=true` only when one of these is in place:

```yaml
# docker-compose.yml
services:
  api:
    restart: unless-stopped        # also brings it back after a console restart
    stop_grace_period: 40s         # longer than SYSTEM_DRAIN_TIMEOUT_MS
    environment:
      RESTART_SUPERVISED: 'true'
```

- **systemd:** `Restart=always` (a clean exit with code 0 is restarted by `always`, not by `on-failure`) and `TimeoutStopSec=40`.
- **PM2:** the default `autorestart: true`.
- **Kubernetes:** a Deployment (`restartPolicy: Always`), with `terminationGracePeriodSeconds: 40`; readiness already answers 503 while draining.

### Endpoints

All need a signed-in user holding the permission, are limited by the IP allowlist, and every write needs step-up. Errors use the usual error body; `config_invalid` adds `violations`.

| Endpoint | Permission | Notes |
| --- | --- | --- |
| `GET /system/status` | `system:config:read` or `system:restart` | `{approvals, ipRestricted, safeMode, versions: {api, web}, pending: [{id, service, version}], restart: {available, reason}}` |
| `GET /system/config?service=api\|web` | `system:config:read` | `{service, version, items: [{key, service, group, type, reload, description, bootstrap, values, source: env\|override\|default, value, isSet, hint: {fingerprint, last4}\|null, overrideVersion, restartRequired}]}`; `value` is null for a secret |
| `PUT /system/config` | `system:config:write` + step-up | body `{service?: 'api', reason, changes: [{key, value: string\|null}]}` (1-50, a key once, `null` removes the override); returns a version: `{id, version, service, status, reason, changes, createdBy, approvedBy, createdAt, appliedAt, restoredFromVersion}` |
| `GET /system/config/versions?service&status&before&limit` | `system:config:read` | `{items: [version], nextBefore}`, newest first |
| `GET /system/config/versions/:id` | `system:config:read` | one version with its diff |
| `GET /system/config/versions/:id/diff?against=previous\|current` | `system:config:read` | `{id, version, service, against, changes}`; `current` is what restoring it would change |
| `POST /system/config/versions/:id/restore` | `system:config:write` + step-up | body `{reason}`; 201 with the new version (`restoredFromVersion` set); `no_changes` when it equals the current state |
| `POST /system/config/versions/:id/approve` / `reject` | `system:config:write` + step-up | `reject` takes `{reason}`; returns the version |
| `GET /system/instances?service` | `system:config:read` or `system:restart` | `{restart: {available, reason}, items: [{id, service, hostname, pid, version, configVersion, status, startedAt, lastSeenAt, uptimeSeconds, memoryMb, restartRequestedAt, restartMode, current}]}` |
| `POST /system/restart` | `system:restart` + step-up | body `{service, mode: single\|rolling\|all, instanceId? (single only), reason}`; 202 `{requestId, service, mode, instances, requestedAt}` |

### Audit and notifications

- **Audit actions:** `system:config-change`, `system:config-restore`, `system:config-propose`, `system:config-approve`, `system:config-reject`, `system:restart`, `system:restart-stalled`, `system:console-denied`. Details hold the service, version, reason and the diff (fingerprints for secrets).
- **Notifications:** every developer gets an in-app notification (category `system`) for each change, proposal, approval and restart, listing the keys but no values. They are created by `InAppNotificationsService.broadcast()`.

### Web

Settings → System. Shown only when the console is enabled and the user holds the permissions.

- **Configuration:** grouped and searchable. Each key shows its source badge (env, override or default), its reload type and "Restart required". Secret fields are write-only; a required reason and a diff preview come before saving; a pending-approval banner shows when four-eyes is on.
- **History:** a timeline with who, when, why, the diff with previous values, and Restore buttons.
- **Instances:** live status (refreshed every 10 s) and restart controls with a confirmation dialog, disabled with the reason when restarts are unavailable.

## Scheduled activities and announcements

Any planned operation can be scheduled ahead of time. Everyone affected is warned in plain, non-technical language, and the operation runs on time by itself. The routes exist whether or not the System console is on; only `restart` and `config_change` need the console.

### Activity types

| Type | What runs at the start time | What runs at the end time |
| --- | --- | --- |
| `restart` | Restarts the chosen service, `rolling` or `all`; finishes when the new servers are online | Nothing |
| `maintenance` | Turns maintenance mode on (with the note as its message) | Turns it off, if the activity turned it on |
| `feature_downtime` | Switches off the chosen features | Switches back on the ones it switched off |
| `config_change` | Applies an earlier applied config version as a new version, then restarts when a restart-type key changed (`restart`: `rolling`, `all` or `none`) | Nothing |
| `update` | Nothing: an announcement for a deployment done outside the app | Nothing |
| `custom` | Nothing: an announcement only | Nothing |

`maintenance` and `feature_downtime` need an end time. An `update` or `custom` activity without an end time is completed at its start.

### Table `scheduled_activities`

- **What:** `id`, `type`, `title`, `starts_at`, `ends_at` null, `timezone` (shown to users, default `SCHEDULE_DEFAULT_TIMEZONE` = `Asia/Manila`), `payload` (JSON: `service` and `mode`, `features`, or `version`, `service` and `restart`). All times are stored in UTC and returned as ISO strings; a request may use any offset.
- **Who and how:** `audience` (`"all"`, or a list of role names), `impact` (`none`, `slow`, `partial`, `unavailable`; default by type), `affected` (plain names shown to users; for `feature_downtime` they default to the feature names).
- **Message and channels:** `message` (an optional note added to every notice) and `channels` (in-app is always on; `email` and `sms` optional).
- **Reminders:** minutes before the start, default `[1440, 60, 15]`.
- **State:** `status` (`scheduled`, `in_progress`, `completed`, `cancelled`, `failed`), `created_by_id`, `requires_approval`, `approved_by_id`, `approved_at`, `cancelled_reason`, `revision` (raised by every move), `scheduled_at`, `executed_at`, `started_at`, `ended_at`, `result`.
- **Support tables:** `scheduler_leases` (`name`, `holder`, `expires_at`) and `activity_notices` (one row per notice sent: unique on `activity_id` + `notice_key`, with the text and `state` `sending`, `delivered` or `skipped`).

### Who can schedule

- `system:schedule` (developer only) and step-up for every change. Reading and previewing need no step-up.
- A `restart` also needs `system:restart` and a `config_change` also needs `system:config:write`, and both need the console (`409 console_disabled` otherwise).
- With `SYSTEM_CONFIG_APPROVALS=2`, a `restart` or `config_change` waits for a second person (`POST /system/activities/:id/approve`, `403 self_approval` for its author). Users are told when it is approved, not before, and it fails instead of running if nobody approved it in time.

### Runner

- **How it runs:** every API instance runs the same loop every `SCHEDULER_TICK_MS`. Per activity, the instance takes a lease (`activity:<id>`, a row with an expiry of `SCHEDULER_LEASE_SECONDS`), moves the activity on with a conditional update and then does the work, so a step runs once even when two instances look at the same moment. If an instance crashes half-way, its lease expires and another instance finishes the step; every action can be repeated safely.
- **Missed runs:** if every instance was down at the start time, the activity starts late, unless it is more than `SCHEDULE_MISSED_GRACE_MINUTES` (30) past `starts_at`. Then it is marked `failed`, users who were told get a "did not go ahead" notice and developers get "A scheduled activity did not run". The end of a timed activity always runs, however late.
- **Reminders:** a reminder is sent when its time comes, once. One that was already due when the activity was scheduled or moved is never sent, and when several were missed only the latest is sent.
- **Notices cut short** (the instance stopped while telling people) are finished later without telling anyone twice.
- **Tables not there yet:** until the migration has run, the runner, the banner and the endpoints stay quiet (the endpoints answer `503 schedule_unavailable`).
- **Linked to the existing switches:** `maintenance` and `feature_downtime` change the same settings as "Maintenance mode and feature switches", through `SettingsService`.

### Notifications to users

Times are written in the activity's time zone, for example "Tue, Dec 15, 10:00 PM (Manila time)". Messages are `system` notifications, `info`, or `warning` when the impact is `unavailable`, and only users in the audience (active accounts) get them. Email and SMS copies use the same words, through the `notification` template. Every notice is claimed in `activity_notices` first, so it is never sent twice.

| When | Title and body (update with impact `unavailable`, 15 minutes) |
| --- | --- |
| On scheduling (or approval) | **Planned update on Tue, Dec 15, 10:00 PM (Manila time)**. "The app may be unavailable for about 15 minutes. Please save your work before then." |
| Reminders | **Reminder: update in 1 hour (10:00 PM)**, the same body |
| Start | **Update in progress**. "The app may be unavailable until 10:15 PM." (without an end time: "for a few minutes") |
| End | **All done!** "Everything is working normally again. Thanks for your patience." |
| Moved | **The update has moved to Wed, Dec 16, 10:00 PM (Manila time)**, with the new effect |
| Cancelled | **The planned update is cancelled**. "Nothing changes for you." |
| Missed | **The planned update did not go ahead**. "Nothing changes for you. We will let you know when there is a new time." |

- The noun is "update" for `restart`, `update` and `config_change`, "maintenance" for `maintenance`, and the title for `custom` ("Office closed on …").
- A feature downtime names what is affected: **Facebook sign-in is unavailable on Tue, Dec 15 from 9:00 PM to 10:00 PM (Manila time)**, "Everything else keeps working." plus the note ("You can still sign in with your email or Google."). Start: "Facebook sign-in is unavailable now"; end: "Facebook sign-in is working again. Thanks for your patience."
- Impacts: `none` "Nothing changes for you."; `slow` "The app may be slow for about …"; `partial` "{affected} may not work for about …" and "Please save your work before then."; `unavailable` as above. For `restart` and `config_change` with an impact, "You may be signed out briefly." is added.
- **Plain words only.** A test checks every type, impact and notice for the words restart, instance, config, deploy, database, server and similar.
- A moved notice is sent when the start or end time changes; other edits (impact, note, audience) are saved without a notice.

### Banner

`GET /api/v1/status` gains `upcoming`: the activities within 72 hours that are announced and meant for the caller (everyone, or the caller's roles when the request carries an access token), plus any in progress. Each item is `{id, kind: update|maintenance|feature|notice, title, message, startsAt, endsAt, timezone, impact, status: scheduled|in_progress}`. The internal type, payload, author and reason are never included. Cached for 10 s and dropped at once when an activity changes.

- **Where it shows:** a thin banner at the top of every page, dismissible per activity, that comes back once it is under an hour away.
- **What it shows:** a countdown in the last hour, a "Details" link with the plain notice, and during the activity a status line instead.

### Endpoints

All need `system:schedule`; creating, changing, cancelling and approving need step-up. Errors carry `errorCode`.

| Endpoint | Notes |
| --- | --- |
| `GET /system/activities?page&limit&status&type&from&to&order` | `{items, page, limit, total, totalPages}` |
| `POST /system/activities/preview` | same body as create; 200 `{banner: {title, message}, notices: [{kind, when, channels: {inApp: {title, body, severity}, email: {subject, text}\|null, sms\|null}}]}`; nothing is saved |
| `POST /system/activities` | body `{type, title, startsAt, endsAt?, timezone?, payload, audience?, impact?, affected?, message?, channels?, reminders?}` (`payload` by type, no other fields); 201 the activity. Refuses `starts_in_past`, `ends_before_start`, `ends_required`, `too_long`, `unknown_features`, `unknown_roles`, `unknown_config_version`, `console_disabled` |
| `GET /system/activities/:id` | the activity: the fields above plus `status`, `requiresApproval`, `approvedBy`, `createdBy`, `cancelledReason`, `revision`, `executedAt`, `startedAt`, `endedAt`, `result` |
| `PATCH /system/activities/:id` | any of the fields except `type`; only while `scheduled` (`409 activity_locked`); `no_changes` when nothing differs |
| `POST /system/activities/:id/cancel` | body `{reason}`; only while `scheduled` |
| `POST /system/activities/:id/approve` | for the activities that wait for a second person |

Audit actions: `system:activity-create`, `-update`, `-cancel`, `-approve`, `-run`, `-complete`, `-fail` and `-notice`. Details hold the type, times, audience and impact, never a payload secret (there are none).

### Web

Settings → System → Schedule:

- a calendar and list view of activities;
- a create form that picks the type, time, duration, audience and impact, with a live preview from the preview endpoint;
- reschedule and cancel actions, and approve when it waits for a second person;
- a history of past activities with their results.

## Maintenance mode and feature switches

These let a super admin turn off a broken feature, such as Facebook login or SMS OTP, while it is being fixed. Users see a clear message instead of an error, which also cuts down duplicate support tickets.

### Settings (`app_settings`, super_admin only, every change audited)

```json
{ "maintenance": { "enabled": false, "message": "We're upgrading the system.", "startsAt": null, "endsAt": null, "allowRoles": ["super_admin", "developer"] },
  "features": {
    "auth.password":        { "enabled": true },
    "auth.social.google":   { "enabled": true },
    "auth.social.facebook": { "enabled": false, "message": "Facebook login is temporarily unavailable. Please use email or Google.", "until": "2026-12-15T10:00:00Z" },
    "auth.passkey":         { "enabled": true },
    "auth.sso":             { "enabled": true },
    "auth.signup":          { "enabled": true },
    "auth.password-reset":  { "enabled": true },
    "auth.recovery":        { "enabled": true },
    "mfa.sms":              { "enabled": true },
    "mfa.email":            { "enabled": true },
    "mfa.totp":             { "enabled": true },
    "mfa.backup":           { "enabled": true },
    "mfa.approve":          { "enabled": true },
    "mfa.passkey":          { "enabled": true },
    "mfa.inapp":            { "enabled": true },
    "notifications.email":  { "enabled": true },
    "notifications.sms":    { "enabled": true } } }
```

- Feature keys come from a fixed catalog in code, so a typo can't create a switch. Apps built on the boilerplate add their own keys, for example `payments.transfer`.
- A feature with no entry is enabled.
- `message` is shown to users. `until` is only an expected-fix time for the message; it never re-enables anything automatically.

### API behaviour

- **`@Feature('auth.social.facebook')`** on a controller or route answers `503 {errorCode:"feature_disabled", feature, message}` with `Retry-After` when `until` is set.
- **MFA methods:** a disabled method is dropped from the `methods` list and from user preferences when they are evaluated, so the user's next fallback method takes over.
  - If disabling leaves a user with no method for a context where MFA is required, the login stays blocked with `503 feature_disabled`. It never lets the user in with less security.
- **Global maintenance**, when `enabled` is true or the time is between `startsAt` and `endsAt`:
  - Every non-exempt request answers `503 {errorCode:"maintenance", message, endsAt}` with `Retry-After`.
  - Exempt: `/api/health*`, `/api/metrics` and `GET /api/v1/status`.
  - Users with a role in `allowRoles` can still sign in and use the system, so admins can verify the fix.
  - Login stays reachable so that those users can authenticate. Everyone else gets the maintenance answer once they are identified.
- **`GET /api/v1/status`** is public, needs no auth and is cached for 10 s. It returns:

  ```json
  { "maintenance": { "active": false, "message": null, "endsAt": null },
    "features": { "auth.social.facebook": { "enabled": false, "message": "…", "until": "…" } } }
  ```

  It lists only disabled features and never internal details.
- **Notification channels:** when one is disabled, sends are queued in the outbox as `pending` and delivered after it is switched back on. OTP sends on a disabled channel fail at once, so the user moves to the next fallback.
- Switch changes take effect within the settings cache TTL (max 10 s), and every API instance reads the same `app_settings` row.

### Web behaviour

- **Maintenance page:** shown while maintenance is active, with the message and the expected end time. The web server polls `/status`.
- **Disabled features:** their buttons are hidden or disabled, with the message shown in place. Examples: the Facebook button on login, the SMS option in the MFA picker, sign-up.
- **Admin settings page:** a "Maintenance & features" section with a toggle, a message and an optional expected-fix time for each feature, plus the global maintenance switch and its schedule.

## Internal APIs

Part A (identity core) exports these for the rest of the app. Part B reaches them through the ports in `src/auth/identity-ports.ts`, bound in `src/auth/account.module.ts`.

| Need | Where | Notes |
| --- | --- | --- |
| Finish a first factor | `LoginPipeline.complete(user, deviceInfo, 'password' \| 'google' \| 'facebook')` in `src/auth/login-pipeline.service.ts` (port: `FirstFactorPort`) | Runs the maintenance gate, the MFA decision, device recording, the new-device alert and token issue. Throws `401 mfa_required {mfaToken, methods}` when a second factor is needed. Every first factor, social login included, must go through it. |
| Finish after the second factor | `LoginPipeline.finishMfaLogin(...)` | Called by `POST /auth/mfa/verify` only. |
| Step-up on a route | `@RequireStepUp(context, { force?, bootstrap? })` in `src/auth/step-up.ts` | Reads `X-Step-Up`. `bootstrap` lets a user with no method pass (first enrollment). `force` asks even when the policy is relaxed (disabling MFA, regenerating backup codes). |
| Step-up in code | `StepUpService.assert(user, token, context, options)` (port: `StepUpPort`) | Use `@RequireStepUp` when the route is yours. |
| Feature switch | `@Feature(key)` in `src/settings/feature.ts` | `503 feature_disabled` with `Retry-After` when `until` is set. Register app keys once at startup with `registerFeatureKeys('payments.transfer')` from `src/settings/features.ts`. |
| Read settings | `SettingsService` (global module): `all()`, `mfaPolicy()`, `signup()`, `notifications()`, `featureState(key)`, `maintenance()` | Cached for at most 10 s and invalidated on a write in the same process. |
| Send a message | `NotificationsService.send({ channel, to, template, data, userId? }, { wait? })` | Writes `notification_outbox`, retries with backoff, routes SMS by country and fails over. Never put codes or tokens in logs. |
| Send the verification email | `EmailVerificationPort.send({ id, email, firstName })`, implemented by `ContactVerificationService` | Creates a 24 h single-use token (only its SHA-256 is stored) and mails `${WEB_BASE_URL}/verify-email#token=<value>`. |
| Resolve a half-finished login | `MfaSessionPort.resolveUserId(mfaToken)`, implemented by `MfaSessionLookup` | Used by the recovery request. |
| Reset MFA | `MfaResetPort.resetAll(userId)` (implemented in `src/auth/identity-adapters.ts`) | Removes TOTP, backup codes, saved method order and the verified phone. |
| End sessions | `SessionsService` in `src/auth/sessions/sessions.service.ts`: `revokeAll(userId, reason)` (replaces `TokenService.revokeAll`: it ends the rows and the refresh families), `terminateOne`, `terminateOthers`, `terminateDevice`, `isEnded(sid, userId)` | Never call `TokenService.revokeAll` or revoke a family directly: the session list and the access-token check would not know. |
| Lockout | `LockoutService.recordFailure(userId)` | Wrong passwords and wrong second-factor codes both count. |

### Rules that hold across the code

- **Email never makes sign-in ask for a code on its own.** A verified email is *available* to every user and is part of the organization's order, but it counts as *enrolled* only once `email` appears in a saved `mfa_preferences` list. A user with no enrolled method therefore gets no sign-in challenge unless the policy requires one. When a check is required, a verified email is the fallback, for sign-in and for sensitive actions.
- **First enrollment.** A user with no method can call `POST /auth/mfa/enroll`, `POST /auth/mfa/confirm` and `POST /auth/phone` without a step-up token (`bootstrap`). Any later change needs one. Everything else that is `sensitive` answers `403 mfa_method_unavailable` until the user has a method (a verified email counts when the check is required).
- **Fail closed.** If feature switches remove every method, a required context answers `503 feature_disabled`; it never lets the user in with less security.
- **Tokens.** Access tokens carry `sid` (session id, the key of `user_sessions`), `did` (device hash) and `mfa_via` (the verified second factor); `JwtAuthProvider` refuses the token of an ended session with `401 session_terminated`. The step-up token is a separate short JWT (`typ step-up+jwt`, key derived from `JWT_ACCESS_SECRET`) bound to the user, the context and `sid`.
- **Audit actions.** In-app notifications are derived from these: `auth:login` (denied, reason `wrong-password` or `mfa-invalid`), `auth:lockout`, `auth:new-device`, `auth:change-password`, `auth:password-reset`, `users:reset-password`, `auth:mfa-enable`, `auth:mfa-recovery-codes`, `auth:mfa-method-add`, `auth:mfa-disable`, `users:reset-mfa`, `users:assign-roles`, `users:manage-status`, `users:revoke-sessions`, `users:revoke-session`, `users:approve`, `auth:identity-link`, `auth:identity-unlink`, `auth:phone-verify`, `auth:phone-change`, `auth:email-verify`, `auth:recovery-decision`. Other events written by part A: `auth:mfa-challenge`, `auth:step-up-start`, `auth:step-up`, `auth:device-revoke`, `auth:device-rename`, `auth:session-revoke`, `auth:sessions-revoke-others`, `auth:security-settings`, `auth:email-verify-resend`, `settings:update`, `settings:maintenance`, `settings:feature-switch`.
- **In-app notifications** are created only by `InAppNotificationsService`, which listens to `AuditService.events$`. Nothing else writes `user_notifications`.
- **Test environments.** `NOTIFICATIONS_STORE_CONTENT=true` with the `outbox` providers keeps OTP codes and link tokens readable in `notification_outbox.payload` (and in `GET /dev/outbox` for a super admin outside production). e2e setup relaxes the `sensitive` policy (`required: false`); the MFA specs switch it on for themselves and restore it.

## Errors

- **Existing shape:** errors keep the current body shape, with `errorCode` set.
- **Codes added by this part:** `mfa_required`, `mfa_invalid`, `mfa_method_unavailable`, `otp_cooldown`, `otp_expired`, `step_up_required`, `link_required`, `pending_approval`, `invalid_token`, `signup_disabled`, `feature_disabled`, `maintenance`, `device_blocked`, `last_sign_in_method`, `session_terminated` (401: the session behind the access token ended), `session_unknown` (409: the access token has no session).
- **Approve on another device:** `approval_number_mismatch`, `approval_closed`, `approval_refused`, `approval_missing`, `approval_no_device`, `approval_not_allowed`.
- **Passkeys:** `passkey_invalid`, `passkey_expired`, `passkey_cloned`, `passkey_not_verified`, `passkey_exists`, `passkey_limit`.
- **Rate limits:** a rate-limited request answers `429` with `Retry-After`.
