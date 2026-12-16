import { getRuntime } from '../../utils/runtime'
import { allowCors, clientCredentials, oauthError, readForm, sendOAuthJson } from '../../utils/sso-flow'

/** OAuth 2.0 token revocation (RFC 7009): 200 whether or not the token was valid, once the client is authenticated. */
export default defineEventHandler(async (event) => {
  if (allowCors(event, 'POST')) return null
  if (event.method !== 'POST') return sendOAuthJson(event, 405, { error: 'invalid_request' })

  const form = await readForm(event)
  const token = form?.get('token')
  const credentials = form ? clientCredentials(event, form) : null
  if (!form || !token || !credentials) return sendOAuthJson(event, 400, { error: 'invalid_request', error_description: 'token is required' })
  try {
    await getRuntime().upstream.request({
      method: 'POST',
      path: '/api/v1/sso/revoke',
      body: { token, tokenTypeHint: form.get('token_type_hint') ?? undefined, clientId: credentials.clientId, clientSecret: credentials.clientSecret }
    }, { trusted: true })
    setResponseStatus(event, 200)
    setResponseHeader(event, 'cache-control', 'no-store')
    return ''
  } catch (error) {
    const info = oauthError(error)
    if (info.error === 'invalid_client' && credentials.basic) setResponseHeader(event, 'www-authenticate', 'Basic realm="oauth2"')
    return sendOAuthJson(event, info.status >= 500 ? 500 : info.status, { error: info.error, error_description: info.description })
  }
})
