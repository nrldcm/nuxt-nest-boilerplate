import { getRuntime } from '../../utils/runtime'
import { clientInfoOf, requestIpOf } from '../../utils/session'
import { allowCors, clientCredentials, oauthError, readForm, sendOAuthJson } from '../../utils/sso-flow'

/** OAuth 2.0 token endpoint (authorization_code and refresh_token grants), for app servers and SPAs alike. */
export default defineEventHandler(async (event) => {
  if (allowCors(event, 'POST')) return null
  if (event.method !== 'POST') return sendOAuthJson(event, 405, { error: 'invalid_request', error_description: 'Use POST' })

  const runtime = getRuntime()
  const limit = runtime.rateLimiter.consume(`sso-token:${requestIpOf(event) ?? 'unknown'}`)
  if (!limit.allowed) {
    setResponseHeader(event, 'retry-after', limit.retryAfterSeconds)
    return sendOAuthJson(event, 429, { error: 'temporarily_unavailable', error_description: 'Too many requests' })
  }

  const form = await readForm(event)
  if (!form) return sendOAuthJson(event, 400, { error: 'invalid_request', error_description: 'Send a single-valued application/x-www-form-urlencoded body' })
  const credentials = clientCredentials(event, form)
  if (!credentials) return sendOAuthJson(event, 400, { error: 'invalid_request', error_description: 'Send the client credentials one way only' })

  const field = (name: string) => form.get(name) ?? undefined
  try {
    const { body } = await runtime.upstream.request({
      method: 'POST',
      path: '/api/v1/sso/token',
      ...clientInfoOf(event),
      body: {
        grantType: field('grant_type') ?? '',
        clientId: credentials.clientId,
        clientSecret: credentials.clientSecret,
        code: field('code'),
        redirectUri: field('redirect_uri'),
        codeVerifier: field('code_verifier'),
        refreshToken: field('refresh_token'),
        scope: field('scope')
      }
    }, { trusted: true })
    return sendOAuthJson(event, 200, body)
  } catch (error) {
    const info = oauthError(error)
    if (info.error === 'invalid_client' && credentials.basic) setResponseHeader(event, 'www-authenticate', 'Basic realm="oauth2"')
    return sendOAuthJson(event, info.status >= 500 ? 500 : info.status, { error: info.error, error_description: info.description })
  }
})
