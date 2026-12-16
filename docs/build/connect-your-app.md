# Connect your app

Do you already have an app? Use the boilerplate with it. First pick what you need.

| I want to... | Use | Read |
| --- | --- | --- |
| **(a)** Let people sign in to my app with their account here | Single sign-on (OpenID Connect) | [Sign in with single sign-on](#a-sign-in-with-single-sign-on) |
| **(b)** Let my app ask "confirm it is you", and put messages in the bell | An app token with the `api` or `notifications` scope | [Confirm it is you and the bell](#b-confirm-it-is-you-and-the-bell) |
| **(c)** Call this API from my own server | An app token with the `api` scope, or a normal sign-in | [Call the API from your server](#c-call-the-api-from-your-server) |
| **(d)** Use only the API, with my own front end | The API alone, without the web app | [Use only the API](#d-use-only-the-api) |
| **(e)** Put this API in front of microservices | The gateway pattern | [Use the API as a gateway](api-gateway.md) |

Two rules hold for (a), (b) and (c):

- **An app session can never do the core's own sensitive actions.** Changing the person's account or security settings answers `403 app_session_not_allowed`. The person must do it in the dashboard. An app can only ask for a check for its own actions.
- **Disabling an app, or removing a scope from it, ends its sessions at once.** Its next call answers `401` (or `invalid_grant` when it refreshes). Send the person to sign in again.

## (a) Sign in with single sign-on

The web app is the sign-in page. Your app sends people there and gets a one-time code back. It exchanges the code for tokens. Only the authorization code flow with PKCE (S256) is supported.

1. In `api-boilerplate`, make a signing key:

   ```bash
   node scripts/generate-sso-key.mjs
   ```

2. Set these in `api-boilerplate/.env`. `SSO_ISSUER` is the web app's public address, with no path and no trailing slash. In production it must be `https`.

   ```bash
   SSO_ISSUER=https://secure.example.com
   SSO_SIGNING_KEYS=<the kid:key line from step 1>
   ```

3. Run `npm run migration:run` in `api-boilerplate`.
4. In the web app, open **Single sign-on** and **Register app**. Pick **Server-side app** (it has a secret) or **Browser or mobile app** (PKCE only). Give the exact redirect URI and the scopes. The secret is shown once. You need the `sso-clients:manage` permission, and the dashboard asks you to confirm it is you.
5. Point a standard OpenID Connect library at the web app's address. Discovery is at `/.well-known/openid-configuration`.

Choose the smallest set of scopes. A third-party app gets `openid profile email`, and perhaps `roles`. Add `offline_access` only if it needs a refresh token.

**The smallest client** is in [`examples/sso-sample-app`](../../examples/sso-sample-app/README.md). It has no dependencies. Copy `lib/oidc.mjs` (110 lines: PKCE, state, nonce, id_token checks, refresh) into your app. Its README has the setup and a tour. The [single sign-on reference](../../api-boilerplate/docs/sso.md) has the endpoints, scopes, logout and key rotation. It also has short examples with `openid-client` and `oidc-client-ts`.

To test without writing an app, run `node scripts/sso-test-client.mjs` in `api-boilerplate`: see [Try it locally](../../api-boilerplate/docs/sso.md#try-it-locally).

## (b) Confirm it is you and the bell

Both need a signed-in person and an app token. The sample app does both, in `lib/core.mjs` and `tell()` in `server.mjs`.

**Confirm it is you.** Before your app moves money or deletes something, it asks the core to check that the person is there.

1. Register the app with the `api` scope.
2. `POST /api/v1/auth/step-up/start` with `{ "context": "sensitive" }` and the app token.
3. If `stepUpToken` is `null`, no check was asked. Treat that as a refusal for risky actions, not as a yes.
4. Otherwise let the person approve on another device (`approve/start`, then poll `approve/status` every 2 seconds), or type a code (`challenge`, then `verify`).
5. Run your action only after the core says yes. Keep the pending action in your own server-side session.

The dashboard shows "<app name> asks you to confirm: <summary>". The name comes from the registration. The summary is one line of plain text, up to 120 characters. An app can ask but never answer an approval. Details: [Confirming a sensitive action from an app](../../api-boilerplate/docs/sso.md#confirming-a-sensitive-action-from-an-app).

**Messages in the bell.** Register the app with the `notifications` scope.

```
POST /api/v1/sso/notifications        Authorization: Bearer <app access token>
{ "title": "You received 1,500.00", "body": "From Juan Dela Cruz.", "severity": "info" }
```

- Without `to`, the message goes to the person the token is for. With `to` (their `sub`), that person must have signed in to your app before. Otherwise: `404 recipient_not_found`.
- `severity` is `info` or `warning`. Title up to 80 and text up to 300 characters. Plain text only.
- Limits per hour: 300 per app, 10 per person per app (`429 rate_limited`).
- People can turn app messages off. The answer is then `{ "delivered": false }`.
- A token with only `notifications` works on this route and nowhere else.

Details: [Messages from an app](../../api-boilerplate/docs/sso.md#messages-from-an-app).

## (c) Call the API from your server

The code has no API keys and no service accounts. Your server acts as a person. There are two ways.

| Way | How | Note |
| --- | --- | --- |
| App token | Sign people in with (a), with the `api` scope. Send `Authorization: Bearer <access token>`. | Acts as that person, with their permissions. Only for apps you trust like the dashboard. |
| Normal sign-in | `POST /api/v1/auth/login`, then `POST /api/v1/auth/refresh`. | A second factor may be asked (`mfa_required`). Use a real user for this. |

Then pick how your calls get past the API's guards:

- **`SSO_DIRECT_API_ACCESS=true`** (default `false`). A call with a valid app token that has the `api` scope may skip request signing and response encryption. Every other call still has to be signed. The API must then be reachable from your server, and rate limits and token checks are its only protection. Add browser origins to `CORS_ORIGINS` if a browser calls it. See [Apps calling the API](../../api-boilerplate/docs/sso.md#apps-calling-the-api).
- **Sign the calls yourself.** A server can keep a secret, so it can send signed requests. This works with any token. See [request signing](../../api-boilerplate/docs/request-signing.md) and [response encryption](../../api-boilerplate/docs/response-encryption.md).

All routes are in Swagger at `/docs` (on in development, off by default in production).

## (d) Use only the API

You can skip the web app and build your own front end on the API. Then you handle these yourself:

| You handle | What it means |
| --- | --- |
| Tokens and refresh | `POST /api/v1/auth/login` returns an access token (15 minutes by default) and a single-use refresh token. Refresh before it ends. Reusing a refresh token ends its whole family. Keep tokens out of page scripts. Send a stable `X-Device-Id` header. |
| Second factor | A sign-in can answer `401` with `mfa_required` and the methods to offer. Continue with `/auth/mfa/challenge` and `/auth/mfa/verify`. |
| Request signing | The API can require an HMAC on every request (`REQUEST_SIGNING=required`). A browser cannot keep that key secret, so leave it `off` for a browser client. Use it only for a server caller. See [request signing](../../api-boilerplate/docs/request-signing.md). |
| Response encryption | `RESPONSE_ENCRYPTION` is `optional` by default. In `required`, a request with no `X-Response-Key` header gets `400`. The key cannot stay secret from page scripts, so use `required` only when every caller is your own server. See [response encryption](../../api-boilerplate/docs/response-encryption.md). |
| CORS | List your front end's address in `CORS_ORIGINS`. |
| Everything the web server does | The web app keeps tokens in a sealed cookie on its server, checks the bot test (Turnstile) and rate-limits. The API does not do these for you. |

The safer choice is a small server of your own between the browser and the API, as the web app does. The browser then holds only a cookie.

## (e) Microservices

See [Use the API as a gateway for your microservices](api-gateway.md).
