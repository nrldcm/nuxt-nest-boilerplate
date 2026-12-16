import { RpcFailure } from '../../utils/errors'
import { getRuntime } from '../../utils/runtime'
import { clientInfoOf, getAppSession, getAuthedClient } from '../../utils/session'
import { errorPagePath, errorRedirect, getSsoFlow, issuerOf, oauthError, promptValues } from '../../utils/sso-flow'

const LOGIN = `/login?redirect=${encodeURIComponent('/oauth2/continue')}`

/**
 * Second step of /oauth2/authorize, reached from this site: with a sign-in, asks the API for a code and sends the
 * browser back to the app; without one, sends the user to the sign-in page, which returns here.
 */
export default defineEventHandler(async (event) => {
  const runtime = getRuntime()
  const flow = await getSsoFlow(event)
  const request = flow.data.request
  if (!request) return sendRedirect(event, errorPagePath('expired'), 302)

  const prompt = promptValues(request)
  const session = await getAppSession(event)
  const finishWithError = async (info: { error: string, description: string }) => {
    await flow.clear()
    return sendRedirect(event, errorRedirect(request.redirectUri, info, request.state, await issuerOf(runtime.upstream)), 302)
  }
  /** Ends this site's sign-in so the user signs in again (prompt=login, max_age). */
  const signInAgain = async () => {
    const refreshToken = session.data.rt
    await session.clear()
    if (refreshToken) {
      await runtime.upstream.request({ method: 'POST', path: '/api/v1/auth/logout', body: { refreshToken }, ...clientInfoOf(event) }, { trusted: true }).catch(() => undefined)
    }
    await flow.update({ reauth: false, signedInAgain: true })
    return sendRedirect(event, LOGIN, 302)
  }

  if (!session.data.rt) {
    if (prompt.includes('none')) return finishWithError({ error: 'login_required', description: 'The user is not signed in' })
    // The sign-in that follows is a fresh one, so prompt=login and max_age are met by it.
    await flow.update({ reauth: false, signedInAgain: true })
    return sendRedirect(event, LOGIN, 302)
  }
  if (flow.data.reauth) return signInAgain()

  // After a forced sign-in the session is new; max_age=0 would otherwise ask for a sign-in forever.
  const { maxAge: _maxAge, ...withoutMaxAge } = request
  const body = flow.data.signedInAgain ? withoutMaxAge : request
  try {
    const { redirectTo } = await getAuthedClient().request<{ redirectTo: string }>(
      session,
      { method: 'POST', path: '/api/v1/sso/authorize', body },
      clientInfoOf(event)
    )
    await flow.clear()
    return sendRedirect(event, redirectTo, 302)
  } catch (error) {
    const expired = error instanceof RpcFailure && (error.errorCode === 'session_expired' || error.errorCode === 'unauthenticated')
    const info = oauthError(error)
    if (expired || (info.error === 'login_required' && !flow.data.signedInAgain)) {
      if (prompt.includes('none')) return finishWithError({ error: 'login_required', description: 'The user must sign in again' })
      return expired ? sendRedirect(event, LOGIN, 302) : signInAgain()
    }
    if (!info.redirect) {
      await flow.clear()
      return sendRedirect(event, errorPagePath(info.error), 302)
    }
    return finishWithError(info)
  }
})
