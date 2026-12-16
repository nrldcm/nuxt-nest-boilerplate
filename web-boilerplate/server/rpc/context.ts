import type { H3Event } from 'h3'
import type { AppEnv } from '../utils/env'
import type { Runtime } from '../utils/runtime'
import type { AuthedCall, SessionStore } from '../utils/authed-client'
import type { UpstreamCall } from '../utils/upstream'
import type { OAuthFlowData } from '../utils/oauth-flow'

export type PublicCall = Omit<UpstreamCall, 'bearer' | 'clientIp' | 'userAgent' | 'edge' | 'requestId' | 'stepUp' | 'deviceId'> & { device?: boolean, trusted?: boolean }

export interface OpContext {
  event: H3Event
  env: AppEnv
  runtime: Runtime
  session: SessionStore
  clientIp?: string
  userAgent?: string
  edge?: Record<string, string>
  now: () => number
  api: <T>(call: AuthedCall) => Promise<T>
  pub: <T>(call: PublicCall) => Promise<T>
  deviceId: () => string
  origin: () => string
  human: (token: string | undefined, action: string) => Promise<void>
  beginOAuth: (flow: OAuthFlowData) => Promise<void>
}
