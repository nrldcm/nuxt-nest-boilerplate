# Sample app: send play money, signed in through the core

A small app **outside** the dashboard that shows how any app plugs into the core's sign-in, "confirm it is you" and notifications. It has no dependencies (Node built-ins only) and keeps its own data: balances, transfers and its own rules. The core knows nothing about money.

What it shows, and where to look:

| The app does | The core provides | File |
| --- | --- | --- |
| Signs people in (code + PKCE, state, nonce, id_token checks, refresh, sign-out) | Single sign-on (`docs/sso.md`) | `lib/oidc.mjs`, `server.mjs` |
| Asks "confirm it is you" before money moves: approve on another device (answered in the dashboard) or a code typed here | Step-up with the app's token, shown on the dashboard as "Sample money app asks you to confirm: Send ₱1,500.00 to Maria Santos" | `lib/core.mjs`, `verifyThen()` in `server.mjs` |
| Lets people with the role `admin` or `manager` approve transfers above ₱5,000.00 | The `roles` claim | `lib/rules.mjs` |
| Puts messages in the people's dashboard bell | The `notifications` scope | `tell()` in `server.mjs` |
| Keeps balances, transfers, idempotency and race safety | Nothing: the app's own database (`node:sqlite`) | `lib/store.mjs` |

Everything else (the page, the money rules) is the app's own business. Copy `lib/oidc.mjs` and `lib/core.mjs` into your app and write the rest yourself.

## Set up

You need the API and the dashboard running, single sign-on switched on (see `api-boilerplate/docs/sso.md`, "Turning it on"), and an account that can open **Single sign-on** in the dashboard (the super admin).

1. **API environment.** `SSO_DIRECT_API_ACCESS=true` in `api-boilerplate/.env`, so the app can call the API without the dashboard's request signing. Restart the API. (Why this is powerful: see "The `api` scope" below.)
2. **Register the app.** Dashboard > **Single sign-on** > **Register app**:
   - Type: **Server-side app** (it keeps a secret). It is already chosen.
   - Name: `Sample money app` (people see it in "Sample money app asks you to confirm: ...").
   - Redirect URI: `http://localhost:4100/callback`
   - Sign-out redirect URI: `http://localhost:4100/`
   - Scopes: open the list and turn on all seven, `openid`, `profile`, `email`, `roles`, `offline_access`, `api`, `notifications` (only the first three are on at first).
   - Press **Register app**. The dashboard asks you to confirm it is you (for example with a code sent to your email), then shows the client ID and the secret **once**: copy both.
3. **App environment.** In `examples/sso-sample-app`: copy `.env.example` to `.env` and set `CLIENT_ID` and `CLIENT_SECRET`. The defaults match a local setup (`ISSUER=http://localhost:3001`, `API_URL=http://localhost:3000`, port `4100`).
4. **Run it:** `node examples/sso-sample-app/server.mjs` (from the repository root), then open <http://localhost:4100>.
5. **People.** Make two or three accounts in the dashboard (Users): at least two ordinary users, and one with the `admin` (or `manager`) role. Each person has to **sign in to the sample app once** before they can be paid or told about a transfer.

For "confirm it is you" to work with the app, a person needs a way to verify (an authenticator app, a phone or email) and, to approve on another device, **a dashboard window open in another browser** where they signed in with a second factor. The organization's verification policy (Settings > Security) decides whether a check is asked at all. If the core asks for none (the person has no way to verify, or "sensitive actions" is switched off), the app refuses to move money and says why: for money, "no check" is never a yes. A new person can always use the code sent to their email.

## A tour

1. Open <http://localhost:4100> in a private window and **Sign in**. You land on the dashboard's sign-in, then back here. The page shows ₱10,000.00.
2. Sign in as a second person in another browser. Now each can see the other in the list.
3. As the first person, send ₱1,500.00. The app asks the core to confirm it is you:
   - **Approve on another device:** the app shows a 2-digit number. In the dashboard (signed in with a second factor, in another browser) a window says **"Sample money app asks you to confirm: Send ₱1,500.00 to Maria Santos"**. Pick the number. The app notices and sends the money.
   - Or choose a code (SMS, email, authenticator, backup) and type it here.
4. Look at the dashboard's bell: the sender ("You sent ₱1,500.00") and the recipient ("You received ...") each have a message, labelled "Sample money app".
5. Send ₱7,500.00. It is above the limit: the money is on hold, "Waiting for approval". People with the role `admin` or `manager` who signed in here get a message ("Approval needed").
6. Sign in as the approver, open **Approvals**. Approve (it asks to confirm it is you, with the sentence "Approve ₱7,500.00 from ... to ...") or reject with a reason (the money goes back). The sender and recipient are told.
7. Press Send twice quickly, or reload after sending: the form carries a request key, so the money moves once.
8. **Sign out** ends the app's session at the core and returns here. It also ends that person's sign-in to the dashboard (the core's logout ends the sign-in on its site); signing out of the dashboard alone leaves the app signed in until its session ends.

## How it looks

The app is drawn like the dashboard so it feels like part of the same product: the same green and zinc colours, 14px Public Sans, a sidebar with the user menu (light, dark or system, kept in a cookie so there is no flash), a navbar with the page title, the same buttons, fields, badges, alerts, empty states and messages, and the "Confirm it is you" window with one method at a time, a 6-box code field (paste works), a resend countdown and the big number. It is plain CSS (`public/style.css`, with the dashboard's token names such as `--ui-bg-elevated`), Lucide icons in one local SVG file and the dashboard's font served locally (licences in `public/`). The pages are small functions in `lib/ui/` (`components.mjs`, `shell.mjs`, `screens/`), so you can restyle them to match your own app. Forms work without JavaScript; `public/app.js` only adds the slide-over menu, the confirmation window, the live summary, the code boxes and the countdowns.

## How it works

- **Sign-in** (`GET /login`, `GET /callback`): a random state, nonce and PKCE verifier are kept in the server-side session; the callback checks the state and `iss`, exchanges the code with the client secret, and verifies the id_token's signature, issuer, audience, expiry, nonce and `at_hash`. Tokens live only in the server's memory; the browser has an httpOnly cookie with a random id. The access token is refreshed shortly before it expires.
- **Confirm it is you** (`lib/core.mjs`): `POST /auth/step-up/start`, then either `approve/start` + polling `approve/status`, or `challenge` + `verify`. When the core says yes, the app runs the action it kept in its session. The summary text is sent with `approve/start`; the core cleans it and shows it only together with the name this app was registered with.
- **Approving here, not in the dashboard:** an app session can ask but never answer. The answer comes from the dashboard.
- **Messages** (`POST /sso/notifications`): to the signed-in person, or to someone (by `sub`) who has signed in to this app before.
- **The page** is rendered by the server with every value escaped, the CSP forbids inline script and style and any outside address, and `public/app.js` reuses the server's `parseAmount` for the live summary.
- **Money** (`lib/store.mjs`): whole centavos, conditional `UPDATE`s, one transaction per change, a unique `(sender, request key)`.

## The `api` scope: powerful, for trusted apps only

This app calls the core's API directly with the signed-in person's access token. A token with the `api` scope **acts as that person on every endpoint they may use**: it can read their profile, change their settings if they may, and start step-up checks. And with `SSO_DIRECT_API_ACCESS=true` those calls skip the dashboard's request signing and response encryption, so the API must be reachable by the app. Only give `api` to apps you built and trust as much as the dashboard itself. A third-party app gets `openid profile email roles` and its own backend. The `notifications` scope, in contrast, only allows the one message route.

## Tests

`node --test examples/sso-sample-app/test/` runs offline: amounts in centavos, PKCE, state and `iss` checks, id_token verification (signature, issuer, audience, expiry, nonce, `at_hash`), the core client, the pages (escaping, no inline script) and the store (starting balance, request keys, no overdraw, maker-checker, refunds). The core's side (step-up for an app session, the summary, the messages) is tested in `api-boilerplate/test/api/sso-apps.e2e-spec.ts`.

## Not covered on purpose

Passkeys (tied to the dashboard's address, so not usable here), production hosting (HTTPS, a shared session store, persistent sessions) and anything about money beyond a sample.
