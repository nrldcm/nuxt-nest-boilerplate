# Sign in with Google or Facebook

One job: make the "Continue with Google" and "Continue with Facebook" buttons work on your computer.

The provider screens change often, so this page names what you need and links to their own help.

## What you need from them

| Provider | You create | You get | Their help |
| --- | --- | --- | --- |
| Google | An OAuth client of type "Web application" | A client ID and a client secret | <https://developers.google.com/identity/protocols/oauth2/web-server> |
| Facebook | An app with "Facebook Login" turned on | An app ID and an app secret | <https://developers.facebook.com/docs/facebook-login/> |

In each console, add this as the **redirect address** (also called "authorized redirect URI" or "valid OAuth redirect URI"):

| Provider | Address |
| --- | --- |
| Google | `http://localhost:3001/auth/oauth/google/callback` |
| Facebook | `http://localhost:3001/auth/oauth/facebook/callback` |

If you moved the web app to another port, use that port. The address must be exact: same scheme, host, port and path.

## Steps

1. Create the client in the provider's console and copy the two values.
2. Open `api-boilerplate/.env` and set the keys for the provider you use:

   ```
   GOOGLE_CLIENT_ID=
   GOOGLE_CLIENT_SECRET=
   FACEBOOK_APP_ID=
   FACEBOOK_APP_SECRET=
   ```

3. Check `OAUTH_REDIRECT_URIS` in the same file. It must list the addresses above, exactly, separated by commas. The example file already has both for `http://localhost:3001`.
4. Restart the API: press Ctrl+C where `node scripts/dev.mjs` runs, and start it again. Saving `.env` does not restart it.
5. Open <http://localhost:3001/login>. The button shows only for a provider that has its keys. No keys, no button.

## What happens when someone signs in

- **A new person.** They become a pending sign-up. An administrator approves it under Sign-up approvals, and gives a role.
- **An email that already has an account.** It is never linked by itself. The person signs in the normal way, then opens Profile & security, Linked accounts, and links Google or Facebook there. After that the button works for them.

## If it does not work

| You see | Do this |
| --- | --- |
| No button on the sign-in page | The keys for that provider are empty, or the API was not restarted. |
| The provider says "redirect_uri_mismatch" or "invalid redirect" | The address in their console is not exactly the one above. |
| You come back to the sign-in page with an error | The callback address is missing from `OAUTH_REDIRECT_URIS`. Add it and restart the API. |
| Facebook refuses a `localhost` address | Keep the app in development mode, and sign in with an account that has a role in the app. |

## Next

Before production, use your real https address in the provider console and in `OAUTH_REDIRECT_URIS`. See [Go live](go-live.md).
