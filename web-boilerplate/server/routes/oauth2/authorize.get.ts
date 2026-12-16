import { getRuntime } from '../../utils/runtime'
import { requestIpOf } from '../../utils/session'
import { authorizeRequestFromQuery, continuePage, errorPagePath, errorRedirect, getSsoFlow, issuerOf, oauthError, promptValues } from '../../utils/sso-flow'

/**
 * OpenID Connect authorization endpoint. Validates the request with the API, keeps it in a short-lived cookie and
 * continues on this site, where the sign-in session is readable. A request whose client or redirect_uri cannot be
 * trusted is answered here and never sent back (no open redirect).
 */
export default defineEventHandler(async (event) => {
  const runtime = getRuntime()
  const limit = runtime.rateLimiter.consume(`sso-authorize:${requestIpOf(event) ?? 'unknown'}`)
  if (!limit.allowed) return sendRedirect(event, errorPagePath('busy'), 302)

  const request = authorizeRequestFromQuery(getQuery(event))
  if (!request) return sendRedirect(event, errorPagePath('invalid_request'), 302)

  try {
    await runtime.upstream.request({ method: 'POST', path: '/api/v1/sso/authorize/check', body: request }, { trusted: true })
  } catch (error) {
    const info = oauthError(error)
    if (!info.redirect) return sendRedirect(event, errorPagePath(info.error), 302)
    return sendRedirect(event, errorRedirect(request.redirectUri, info, request.state, await issuerOf(runtime.upstream)), 302)
  }

  const flow = await getSsoFlow(event)
  await flow.clear()
  await flow.update({ request, reauth: promptValues(request).includes('login') })
  return continuePage(event, '/oauth2/continue')
})
