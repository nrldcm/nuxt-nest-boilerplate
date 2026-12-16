# Single sign-on (OpenID Connect provider)

Lets apps on other domains sign users in with their account here. The app sends the user to the web app (for example `https://secure.example.com`). The user signs in there once, with password, MFA or a social login, and is sent back to the app with a one-time code. The app exchanges the code for tokens.

The web app is the public **issuer**: every URL an app uses is on the web origin. The web server (BFF) passes each protocol request to the API's `/api/v1/sso/*` endpoints over the signed and encrypted channel. The API holds all the logic and data. The API itself can stay private.

Supported: authorization code flow with PKCE (S256 only), refresh tokens, `id_token` signed with ES256, userinfo, JWKS, discovery, token revocation (RFC 7009) and RP-initiated logout.
Not supported: implicit and hybrid flows, dynamic client registration, consent screens (every app is first-party), front-channel and back-channel logout, and request objects.

## Turning it on

1. Generate a signing key in `api-boilerplate`:

   ```sh
   node scripts/generate-sso-key.mjs
   ```

   It prints one `kid:key` line.

2. Set the API environment:

   ```sh
   SSO_ISSUER=https://secure.example.com   # the web app's public origin: no path, no trailing slash
   SSO_SIGNING_KEYS=sso-2026-12:MIGHAgEAMBMG...
   ```

   With no signing key, every SSO endpoint answers `404`. In production `SSO_ISSUER` must be `https`.

3. Run the migrations (`npm run migration:run`). They create `sso_clients` and `sso_authorization_codes`.

4. Register an app in the web app under **Single sign-on**. You need the `sso-clients:read` permission to see apps and `sso-clients:manage` to change them. By default only the super admin role has these. Registering an app, rotating its secret and removing it each ask for step-up verification.

The `auth.sso` feature switch, under Settings > Features, turns sign-in for apps off without a redeploy.

| Variable | Default | Meaning |
| --- | --- | --- |
| `SSO_ISSUER` | none | Public web origin. Goes in `iss` and in every endpoint URL. Required when keys are set. |
| `SSO_SIGNING_KEYS` | empty | Comma-separated `kid:base64url(PKCS#8 DER P-256 private key)`. The first key signs. Every key is published in the JWKS. |
| `SSO_CODE_TTL_SECONDS` | `60` | How long an authorization code can be used (10–600). |
| `SSO_ID_TOKEN_TTL` | `5m` | Lifetime of the `id_token`. |
| `SSO_DIRECT_API_ACCESS` | `false` | Whether apps may call the API directly. See [Apps calling the API](#apps-calling-the-api). |

Access and refresh tokens use the normal `ACCESS_TOKEN_TTL`, `REFRESH_TOKEN_TTL` and `REFRESH_TOKEN_ABSOLUTE_TTL`.

## App types

| Type | For | Authenticates with |
| --- | --- | --- |
| Server-side (`confidential`) | Apps with a backend that can keep a secret | `client_secret_basic` or `client_secret_post`, **and** PKCE |
| Browser or mobile (`public`) | SPAs and native apps | PKCE only (`token_endpoint_auth_method: none`) |

- The client secret is shown once, when the app is registered or its secret is rotated. Only a hash is stored. Rotating the secret stops the old one at once.
- Redirect URIs must match exactly; there are no wildcards. Allowed forms:
  - `https` URLs, for both app types.
  - `http` on `127.0.0.1`, `[::1]` or `localhost`, for both app types.
  - Reverse-domain custom schemes such as `com.example.app:/callback`, for public apps only.
  - URIs with fragments or credentials are refused.
- An app may ask only for the scopes it was registered with.

## Endpoints

All of them are on the issuer origin. Discovery is at `/.well-known/openid-configuration`.

| Endpoint | Method | Notes |
| --- | --- | --- |
| `/oauth2/authorize` | GET | Starts sign-in. |
| `/oauth2/token` | POST | Form-encoded. Grants `authorization_code` and `refresh_token`. Responses are `no-store`. |
| `/oauth2/userinfo` | GET, POST | Bearer access token with the `openid` scope. |
| `/oauth2/jwks` | GET | Public keys for `id_token`. Cached for 5 minutes. |
| `/oauth2/revoke` | POST | Revokes a refresh or access token of the calling app, which ends its session. Answers `200` for an unknown token too. |
| `/oauth2/logout` | GET | RP-initiated logout. |

The token, userinfo, revoke, JWKS and discovery endpoints allow CORS from any origin without cookies, so a browser app can call them.

### Scopes

| Scope | Gives |
| --- | --- |
| `openid` | Required. `sub` and an `id_token`. |
| `profile` | `name`, `given_name`, `family_name` |
| `email` | `email`, `email_verified` |
| `roles` | `roles` (role names) |
| `offline_access` | A refresh token. Without it, the app gets an access token only. |
| `api` | The access token works on this API's endpoints. See [Apps calling the API](#apps-calling-the-api). |
| `notifications` | The app may send in-app messages to its users. See [Messages from an app](#messages-from-an-app). |

### Authorization request

```
GET /oauth2/authorize?response_type=code
  &client_id=…&redirect_uri=…
  &scope=openid%20email%20offline_access
  &state=…&nonce=…
  &code_challenge=…&code_challenge_method=S256
  [&prompt=none|login] [&max_age=seconds]
```

- Unknown or disabled app, or a `redirect_uri` that is not registered: the user sees an error page here and is **not** redirected.
- Any other problem goes back to the app: `redirect_uri?error=…&error_description=…&state=…&iss=…`.
- `prompt=none` never shows a page. A user who is not signed in comes back with `error=login_required`.
- `prompt=login` and `max_age` make the user sign in again.
- On success: `redirect_uri?code=…&state=…&iss=…`. Check `iss` against the issuer (RFC 9207).

### Token response

```json
{
  "access_token": "…",
  "token_type": "Bearer",
  "expires_in": 900,
  "refresh_token": "…",
  "id_token": "…",
  "scope": "openid email offline_access"
}
```

The `id_token` claims:
- `iss`, `sub`, `aud` (the client ID), `azp`, `exp`, `iat`
- `auth_time`, `nonce` and `amr`, which are left out of an `id_token` from a refresh. `amr` is `pwd` or `sso` (social login), plus `mfa` when a second factor was used
- `sid`, `at_hash`
- Profile and email claims, if those scopes were granted

Each sign-in through an app is a normal session of the user:
- It shows in the user's sessions list.
- "Sign out everywhere" and an admin revoke end it.
- Refresh tokens rotate, and reusing an old one ends the session.
- A refresh token works only for the app that received it.

Security behaviour:
- A code works once, for 60 seconds, for the same app and `redirect_uri`, and only with the right `code_verifier`.
- Using a code a second time ends the session issued from it.

## Try it locally

`scripts/sso-test-client.mjs` is a small test app with no dependencies. It signs in through the web app the way a real app would, and checks every step. Use it for development only.

1. Start the API and the web app. Single sign-on must be on: see [Turning it on](#turning-it-on).
2. Start the test app in `api-boilerplate`:

   ```sh
   node scripts/sso-test-client.mjs
   ```

   It listens on `http://localhost:4000` and uses `http://localhost:3001` as the issuer. Change these with `PORT` and `ISSUER`.

3. In the web app, open **Single sign-on** and click **Register app**:
   - Type: **Server-side app**, or **Browser or mobile app** to try a public app.
   - Redirect URI: `http://localhost:4000/callback`
   - Sign-out redirect URI: `http://localhost:4000/`
   - Scopes: `openid`, `profile`, `email`, `roles`, `offline_access`

4. Open `http://localhost:4000`. Paste the client ID, and the secret for a server-side app; leave the secret empty for a public app. Click **Save**.

5. Click **Sign in**. After you sign in, the log shows each check: green passed, red failed.

| Button | What you should see |
| --- | --- |
| Sign in | You are sent back with a code. The token exchange succeeds, and the `id_token` passes its signature and claim checks. |
| Sign in, a second time | You come straight back without a password prompt: single sign-on. |
| Silent check (prompt=none) | You come straight back with no page shown. When you are signed out, it returns `login_required` instead. |
| Sign in again (prompt=login) | The sign-in page appears even though you are signed in. |
| Userinfo | Your profile. Its `sub` is the same as in the `id_token`. |
| Refresh | New tokens, with a new refresh token (rotation). |
| Replay last code | `400 invalid_grant`, and the session that code produced is ended. A Refresh afterwards fails. |
| Revoke | `200`. A Refresh afterwards fails. |
| Sign out | You are signed out of the web app and sent back to the test app, with the `state` matching. |

The test app keeps its settings and sessions in memory. Restarting it forgets them.

## Example: server-side app

Any certified OpenID Connect client library works. With [`openid-client`](https://github.com/panva/openid-client) v6 in Node:

```js
import * as client from 'openid-client'

const config = await client.discovery(new URL('https://secure.example.com'), CLIENT_ID, CLIENT_SECRET)

// Start sign-in: keep verifier, state and nonce in the user's session on your server.
const verifier = client.randomPKCECodeVerifier()
const state = client.randomState()
const nonce = client.randomNonce()
const url = client.buildAuthorizationUrl(config, {
  redirect_uri: 'https://shop.example.com/callback',
  scope: 'openid profile email offline_access',
  code_challenge: await client.calculatePKCECodeChallenge(verifier),
  code_challenge_method: 'S256',
  state,
  nonce
})
// redirect the browser to url

// Callback
const tokens = await client.authorizationCodeGrant(config, new URL(req.url, 'https://shop.example.com'), {
  pkceCodeVerifier: verifier,
  expectedState: state,
  expectedNonce: nonce
})
const claims = tokens.claims() // verified id_token: claims.sub is the user id
```

## Example: browser app (SPA)

Register the app as **Browser or mobile** with its callback URL, for example `https://app.example.com/callback`. Use a library that does PKCE, such as [`oidc-client-ts`](https://github.com/authts/oidc-client-ts):

```js
import { UserManager } from 'oidc-client-ts'

const auth = new UserManager({
  authority: 'https://secure.example.com',
  client_id: CLIENT_ID,
  redirect_uri: 'https://app.example.com/callback',
  post_logout_redirect_uri: 'https://app.example.com/',
  scope: 'openid profile email',
  response_type: 'code'
})

await auth.signinRedirect()            // on "Sign in"
const user = await auth.signinCallback() // on /callback
await auth.signoutRedirect()           // on "Sign out"
```

Keep tokens in memory where you can. Give a browser app `offline_access` only if it really needs to stay signed in across reloads.

## Logout

```
GET /oauth2/logout?id_token_hint=…&post_logout_redirect_uri=…&state=…
```

- Ends the user's sign-in on this site.
- With a valid `id_token_hint`, also ends the app session that token belongs to.
- Redirects to `post_logout_redirect_uri` only when the URI is registered for the app. Otherwise the user lands on the sign-in page.
- The app identifies itself with `id_token_hint` or `client_id`.

Other apps the user signed in to keep their own sessions until those expire or are revoked. There is no front-channel or back-channel logout.

A request that comes from another site is first answered with a page that sends the browser back to the same URL. That second, same-site request is the one that signs the user out. A plain link elsewhere therefore cannot sign the user out without them seeing it. This is the same hop the sign-in flow uses for the session cookie, which is `SameSite=Strict`.

## Apps calling the API

An access token with the `api` scope is accepted on API endpoints like any user token. Permissions, policies and step-up all apply to the user, as usual. Tokens without `api` are refused on API endpoints; they still work on userinfo.

In production the API is usually private and needs signed requests (`REQUEST_SIGNING=required`, `RESPONSE_ENCRYPTION=required`). Apps cannot sign requests, so there are two setups:

- **Identity only** (`SSO_DIRECT_API_ACCESS=false`, the default). Apps get the user from the `id_token` and userinfo, and keep their own data in their own backend. The API stays private.
- **Direct API access** (`SSO_DIRECT_API_ACCESS=true`). An **unsigned** request skips request signing and response encryption, but only when its bearer token is a valid app token with the `api` scope. Everything else still has to be signed. To use it:
  - Publish the API, for example at `https://api.example.com`.
  - Add the browser apps' origins to `CORS_ORIGINS`.

  The trade-off: the API is reachable from the internet. It is no longer protected by network isolation, and these requests are not protected by signing. Its rate limits and token checks are what stand between it and the outside.

### Why `api` is powerful

An app token with `api` is the person: every endpoint the person can use accepts it, with the person's own permissions, and the app can start a step-up check on their behalf. That is why `api` is for apps you trust as much as the dashboard (your own, first-party). A third-party app should get `openid`, `profile`, `email` and perhaps `roles`, and keep its own data. Only register `api` for an app whose code you control.

## Confirming a sensitive action from an app

An app can ask the core to confirm that the person is there before it does something sensitive (move money, delete something). It uses the normal step-up endpoints with its app token. There is nothing to register apart from the `api` scope.

1. `POST /api/v1/auth/step-up/start` with `{ "context": "sensitive" }`. If the answer has `stepUpToken: null`, no check was asked (the organization switched it off, or the person has nothing to verify with): an app that moves money or deletes things should treat that as a refusal, as the sample app does, not as a yes. Otherwise it returns `mfaToken` and the `methods` the person may use.
2. Either:
   - **Approve on another device.** `POST /auth/step-up/approve/start` with `{ mfaToken, summary }` returns a 2-digit `number`. Show it. The person opens the dashboard on a device where they are signed in with a second factor and picks that number. The app polls `POST /auth/step-up/approve/status` every 2 seconds until `approved`. The dashboard shows **"<app name> asks you to confirm: <summary>"**.
   - **A code.** For SMS or email, `POST /auth/step-up/challenge` with `{ mfaToken, method }` sends it. Then `POST /auth/step-up/verify` with `{ mfaToken, method, code }` for SMS, email, authenticator and backup codes. A passkey is tied to the dashboard's address and cannot be used from another address.
3. The answer carries a step-up token (valid 5 minutes, only for this session). The app then does what the person confirmed.

What is guaranteed, and what is not:

- The app name in the prompt comes from the registration (the session's client), never from the request. The summary is shown only together with it, so it cannot pass for a message from the dashboard.
- The summary is plain text: one line, links and markup removed, at most 120 characters, and ignored for requests that do not come from an app session.
- An app session is refused on the core's own sensitive actions (`403 app_session_not_allowed`), such as changing the person's account or security settings. An app asks for a check for its own actions only.
- Disabling an app, or taking a scope away from it, ends its sessions at once: its next call answers `401` (or `invalid_grant` when it refreshes), and the app must send the person to sign in again.
- An app session can ask but **never answer** an approval, and never sees the requests of the person's other sessions. Only a dashboard session verified with a second factor (or on a trusted device) can answer.
- The check is not tied to one specific action: it proves that the person is there and saw the sentence. Keep the pending action in your own server-side session, as `examples/sso-sample-app` does, and run it only after the core says yes.

## Messages from an app

An app registered with the `notifications` scope can leave a message in the in-app inbox (the bell) of its users.

```
POST /api/v1/sso/notifications        Authorization: Bearer <app access token>
{ "title": "You received ₱1,500.00", "body": "From Juan Dela Cruz.", "severity": "info", "to": "<sub>" }
```

- `to` is optional: without it the message goes to the person the token is for. With it, the `sub` must belong to someone who has signed in to **this** app before. Anyone else answers `404 recipient_not_found`, the same as an unknown person.
- The message is labelled with the app's registered name ("Sample money app: You received ₱1,500.00") and has the category `app`. `severity` is `info` or `warning`, never `critical`.
- Plain text only: one line, no links or markup, title up to 80 and text up to 300 characters.
- Limits per hour: 300 per app and 10 per person per app (`429 rate_limited`).
- People control `app` messages in their notification preferences. When they turned in-app messages for apps off, the answer is `{ "delivered": false }`. There is never an email or text unless the person asked for it.
- The route accepts a token with only the `notifications` scope; such a token is refused on every other endpoint. With `SSO_DIRECT_API_ACCESS=true` this route (and only this one) may also be called unsigned by such an app.

An app that wants its own audit entries keeps its own log: the core does not write one for these messages.

## Example: the sample app

`examples/sso-sample-app` (no dependencies) signs people in, moves play money between them, asks for a step-up check before money moves and sends the notifications above. Its README has the setup and a tour.

## Key rotation

1. Generate a new key and put it **second** in `SSO_SIGNING_KEYS`. Deploy. The JWKS now has both keys, and apps that cache the JWKS pick up the new one.
2. After a while, at least as long as apps cache the JWKS, move the new key **first**. Deploy. New tokens are signed with it.
3. After `SSO_ID_TOKEN_TTL`, plus any time an app keeps `id_token` values for `id_token_hint`, remove the old key.

The web app caches discovery and the JWKS for 5 minutes.
