// What this app asks of the core (the API behind single sign-on), with the user's access token:
//  - step-up: "confirm it is you" before money moves (approve on another device, or a code);
//  - notifications: a message in the person's dashboard bell.
// The token is the one the app got when the person signed in, so every call is made as that person.

export class CoreError extends Error {
  constructor(status, body) {
    super(body?.message ?? `The core answered ${status}`)
    this.status = status
    this.errorCode = body?.errorCode
  }
}

export function createCore({ apiUrl, fetch = globalThis.fetch }) {
  async function call(token, path, body) {
    const res = await fetch(`${apiUrl}/api/v1${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${token}`, 'user-agent': 'sso-sample-app' },
      body: JSON.stringify(body ?? {}),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new CoreError(res.status, json)
    return json
  }

  return {
    /** `{ stepUpToken: null }` when the organization asks for nothing, otherwise `{ mfaToken, methods: [{ type, target?, inApp? }] }`. */
    start: (token) => call(token, '/auth/step-up/start', { context: 'sensitive' }),
    /** Sends a code by SMS or email. */
    challenge: (token, mfaToken, method) => call(token, '/auth/step-up/challenge', { mfaToken, method }),
    /** An SMS or email code, an authenticator code or a backup code. Resolves when the check passed. */
    verify: (token, mfaToken, method, code) => call(token, '/auth/step-up/verify', { mfaToken, method, code }),
    /** Asks the person's dashboard. `summary` is shown there as "<this app's name> asks you to confirm: <summary>". Returns the number to show. */
    approveStart: (token, mfaToken, summary) => call(token, '/auth/step-up/approve/start', { mfaToken, summary }),
    /** `{ status: 'pending' | 'approved' | 'denied' | 'blocked' | 'expired' }`, with a step-up token once approved. */
    approveStatus: (token, mfaToken) => call(token, '/auth/step-up/approve/status', { mfaToken }),
    /** A message in a person's inbox. `to` is a `sub` of someone who signed in to this app; leave it out for the token's own person. */
    notify: (token, { to, title, body, severity = 'info' }) => call(token, '/sso/notifications', { ...(to ? { to } : {}), title, body, severity }),
  }
}
