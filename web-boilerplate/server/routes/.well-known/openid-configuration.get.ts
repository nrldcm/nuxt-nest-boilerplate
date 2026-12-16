import { getRuntime } from '../../utils/runtime'
import { allowCors, cachedPublic } from '../../utils/sso-flow'

/** OpenID Provider discovery document (OpenID Connect Discovery 1.0). */
export default defineEventHandler(async (event) => {
  allowCors(event, 'GET')
  try {
    const metadata = await cachedPublic(getRuntime().upstream, '/api/v1/sso/metadata')
    setResponseHeader(event, 'cache-control', 'public, max-age=300')
    return metadata
  } catch {
    throw createError({ statusCode: 404, statusMessage: 'Not found' })
  }
})
