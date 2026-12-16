import { getRuntime } from '../../utils/runtime'
import { allowCors, cachedPublic } from '../../utils/sso-flow'

/** The public keys apps use to verify ID tokens. */
export default defineEventHandler(async (event) => {
  allowCors(event, 'GET')
  try {
    const jwks = await cachedPublic(getRuntime().upstream, '/api/v1/sso/jwks')
    setResponseHeaders(event, { 'cache-control': 'public, max-age=300', 'content-type': 'application/jwk-set+json' })
    return jwks
  } catch {
    throw createError({ statusCode: 404, statusMessage: 'Not found' })
  }
})
