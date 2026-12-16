// What to tell the person when signing in fails because the app is not fully registered yet, instead of "something went wrong".
// Only the error code is used: its description comes from the address bar, so anyone could put any text there.

/** [title, text] for a sign-in problem with a known way out, or null. */
export function signInHelp(code, { coreName, scope, redirectUri }) {
  const where = `Open ${coreName} > Single sign-on and choose this app`
  switch (code) {
    case 'missing_secret':
    case 'invalid_client':
      return ['This app is not set up yet', `${where}. Choose Rotate secret, paste the new secret after CLIENT_SECRET= in this app's .env file, then restart the app.`]
    case 'invalid_scope':
      return ['This app needs more scopes', `${where}. Turn on these scopes and save: ${scope.split(' ').join(', ')}. Then sign in again.`]
    case 'redirect_uri_mismatch':
      return ['This address is not registered', `${where}. Add ${redirectUri} as a redirect URI, then sign in again.`]
    case 'state_mismatch':
      return ['This sign-in is out of date', 'It was started in another tab, or a while ago. Go back and sign in again.']
    case 'issuer_mismatch':
      return ['This sign-in did not come from the right place', `The answer did not say it came from ${coreName}. Check that ISSUER in this app's .env is the dashboard's address, then sign in again.`]
    case 'access_denied':
      return ['Sign-in was cancelled', 'You can try again whenever you are ready.']
    default:
      return null
  }
}
