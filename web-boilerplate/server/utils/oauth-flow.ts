import type { H3Event } from 'h3'
import type { OAuthProvider } from '../../shared/types/api'
import { getEnv } from './env'

export interface OAuthFlowData {
  state?: string
  provider?: OAuthProvider
  intent?: 'login' | 'link'
  redirect?: string
}

const OAUTH_FLOW_SECONDS = 600

export async function getOAuthFlow(event: H3Event) {
  const env = getEnv()
  return await useSession<OAuthFlowData>(event, {
    name: env.cookieSecure ? '__Host-oauth' : 'oauth',
    password: env.sessionPassword,
    maxAge: OAUTH_FLOW_SECONDS,
    sessionHeader: false,
    cookie: { httpOnly: true, secure: env.cookieSecure, sameSite: 'lax', path: '/' }
  })
}

export function stateFromAuthorizationUrl(value: string): string | undefined {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:') return undefined
    return url.searchParams.get('state') ?? undefined
  } catch {
    return undefined
  }
}
