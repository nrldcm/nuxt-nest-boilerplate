import { getRuntime } from '../../utils/runtime'
import { allowCors, oauthError, readForm, sendOAuthJson } from '../../utils/sso-flow'

const BEARER = /^Bearer\s+([A-Za-z0-9._~+/-]+=*)$/i

/** OpenID Connect userinfo endpoint: the claims an app's access token may see. */
export default defineEventHandler(async (event) => {
  if (allowCors(event, 'GET, POST')) return null
  if (event.method !== 'GET' && event.method !== 'POST') return sendOAuthJson(event, 405, { error: 'invalid_request' })

  let accessToken = BEARER.exec(getRequestHeader(event, 'authorization') ?? '')?.[1]
  if (!accessToken && event.method === 'POST') accessToken = (await readForm(event))?.get('access_token') ?? undefined
  if (!accessToken || accessToken.length > 4096) {
    setResponseHeader(event, 'www-authenticate', 'Bearer realm="oauth2"')
    return sendOAuthJson(event, 401, { error: 'invalid_token', error_description: 'An access token is required' })
  }
  try {
    const { body } = await getRuntime().upstream.request({ method: 'POST', path: '/api/v1/sso/userinfo', body: { accessToken } }, { trusted: true })
    return sendOAuthJson(event, 200, body)
  } catch (error) {
    const info = oauthError(error)
    if (info.error === 'invalid_token') {
      setResponseHeader(event, 'www-authenticate', 'Bearer realm="oauth2", error="invalid_token"')
      return sendOAuthJson(event, 401, { error: 'invalid_token', error_description: info.description })
    }
    return sendOAuthJson(event, info.status >= 500 ? 500 : info.status, { error: info.error, error_description: info.description })
  }
})
