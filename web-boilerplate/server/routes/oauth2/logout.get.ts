import { getRuntime } from '../../utils/runtime'
import { clientInfoOf, getAppSession } from '../../utils/session'
import { continuePage, param } from '../../utils/sso-flow'

/**
 * OpenID Connect RP-initiated logout. Ends the sign-in on this site and the app session named by id_token_hint, then
 * returns to the app only if post_logout_redirect_uri is registered for it; otherwise to the sign-in page.
 */
export default defineEventHandler(async (event) => {
  // Arriving from the app's site, the SameSite=Strict session cookie is not sent: continue once on this site first.
  if (getRequestHeader(event, 'sec-fetch-site') === 'cross-site') return continuePage(event, event.path)

  const runtime = getRuntime()
  const query = getQuery(event)
  const session = await getAppSession(event)
  const refreshToken = session.data.rt
  await session.clear()
  if (refreshToken) {
    await runtime.upstream.request({ method: 'POST', path: '/api/v1/auth/logout', body: { refreshToken }, ...clientInfoOf(event) }, { trusted: true }).catch(() => undefined)
  }

  let target = '/login?reason=signed-out'
  try {
    const { body } = await runtime.upstream.request({
      method: 'POST',
      path: '/api/v1/sso/end-session',
      body: {
        idTokenHint: param(query.id_token_hint),
        clientId: param(query.client_id),
        postLogoutRedirectUri: param(query.post_logout_redirect_uri),
        state: param(query.state)
      }
    }, { trusted: true })
    const redirectTo = (body as { redirectTo?: string | null }).redirectTo
    if (redirectTo) target = redirectTo
  } catch {
    // The sign-in on this site has ended; without a verified app there is nowhere else to go.
  }
  return sendRedirect(event, target, 302)
})
