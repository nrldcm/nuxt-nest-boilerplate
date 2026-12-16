import { isIP } from 'node:net'
import type { H3Event } from 'h3'
import { createAuthedClient, type SessionData, type SessionStore } from './authed-client'
import { getEnv } from './env'
import { getRuntime } from './runtime'

export type SessionHandle = SessionStore & { readonly id: string | undefined }

export async function getAppSession(event: H3Event): Promise<SessionHandle> {
  const env = getEnv()
  const session = await useSession<SessionData>(event, {
    name: env.cookieSecure ? '__Host-sid' : 'sid',
    password: env.sessionPassword,
    maxAge: env.sessionMaxAgeSeconds,
    sessionHeader: false,
    cookie: { httpOnly: true, secure: env.cookieSecure, sameSite: 'strict', path: '/' }
  })
  return session as unknown as SessionHandle
}

/** The visitor's address. X-Forwarded-For is only read behind a trusted proxy, and only an IP address is accepted from it. */
export function requestIpOf(event: H3Event): string | undefined {
  const env = getEnv()
  const ip = getRequestIP(event, { xForwardedFor: env.trustProxy }) ?? undefined
  if (ip && isIP(ip)) return ip
  return env.trustProxy ? getRequestIP(event) ?? undefined : undefined
}

export function clientIpOf(event: H3Event): string | undefined {
  if (!getEnv().forwardClientIp) return undefined
  return requestIpOf(event)
}

export interface ClientInfo {
  clientIp?: string
  userAgent?: string
  edge?: Record<string, string>
}

const EDGE_HEADERS = ['cf-ipcountry', 'cf-region', 'cf-ipcity'] as const

/** Only a trusted proxy may say where a visitor is; without one, anybody could send these headers. */
function edgeLocation(event: H3Event): Record<string, string> | undefined {
  if (!getEnv().trustProxy) return undefined
  const found = EDGE_HEADERS.flatMap((name) => {
    const value = getRequestHeader(event, name)?.slice(0, 100)
    return value ? [[name, value] as const] : []
  })
  return found.length > 0 ? Object.fromEntries(found) : undefined
}

/** Who is calling, as passed on to the API with every request made for them. */
export function clientInfoOf(event: H3Event): ClientInfo {
  return { clientIp: clientIpOf(event), userAgent: getRequestHeader(event, 'user-agent')?.slice(0, 255) || undefined, edge: edgeLocation(event) }
}

let authed: ReturnType<typeof createAuthedClient> | undefined

export function getAuthedClient() {
  if (!authed) {
    const { upstream, refresher } = getRuntime()
    authed = createAuthedClient({ upstream, refresher })
  }
  return authed
}
