import type { OpContext, PublicCall } from '../../../server/rpc/context'
import type { AuthedCall, PendingMfa, SessionData } from '../../../server/utils/authed-client'
import { createHumanCheck } from '../../../server/utils/human'

export interface RecordedCall {
  method: string
  path: string
  body?: unknown
  query?: unknown
  stepUp?: string
  deviceId?: string
  via: 'api' | 'pub' | 'trusted'
}

export interface ContextOptions {
  session?: SessionData
  respond?: (call: RecordedCall) => unknown
  turnstile?: OpContext['env']['turnstile']
  now?: number
  limiterAllowed?: boolean
}

export const ALL_METHODS: PendingMfa['methods'] = [{ type: 'sms', target: '+63•••••4321' }, { type: 'email', target: 'n•••@x.co' }, { type: 'totp' }, { type: 'backup' }, { type: 'approve' }, { type: 'passkey' }]

export function pendingMfa(overrides: Partial<PendingMfa> = {}): PendingMfa {
  return { token: 'mfa-secret-token', kind: 'login', context: 'login', methods: ALL_METHODS, exp: Number.MAX_SAFE_INTEGER, ...overrides }
}

export function defaultRespond(call: RecordedCall): unknown {
  if (call.path.endsWith('/auth/me')) return { id: 'me' }
  if (call.path.endsWith('/auth/passkey/options')) return { ticket: 'server-only-ticket', options: { challenge: 'abc' } }
  if (call.path.endsWith('/passkey/options')) return { options: { challenge: 'abc' } }
  if (call.path.endsWith('/auth/login') || call.path.endsWith('/auth/mfa/verify') || call.path.endsWith('/auth/passkey/login') || call.path.endsWith('/auth/mfa/passkey/verify')) return { accessToken: 'at', refreshToken: 'rt', expiresIn: 900, tokenType: 'Bearer' }
  if (call.path.endsWith('/start') && call.path.includes('/oauth/')) return { authorizationUrl: 'https://accounts.example.com/o/auth?state=abcdefghijklmnop1234' }
  if (call.path.endsWith('/approve/start')) return { number: 47, expiresInSeconds: 120, pollAfterSeconds: 2 }
  if (call.path.endsWith('/approve/status')) return { status: 'pending', number: 47, expiresInSeconds: 90, pollAfterSeconds: 2 }
  if (call.path.endsWith('/approvals/pending')) return { items: [], serverTime: '2026-01-01T00:00:00.000Z' }
  if (call.path.includes('/auth/approvals/')) return { status: 'denied' }
  if (call.path.endsWith('/step-up/verify')) return { stepUpToken: 'su-token', expiresInSeconds: 300 }
  if (call.path.endsWith('/step-up/start')) return { mfaToken: 'mfa-step', methods: [{ type: 'totp' }] }
  if (call.path.endsWith('/auth/signup') || call.path.endsWith('/password/forgot') || call.path.endsWith('/recovery/request')) return { message: 'ok' }
  return undefined
}

export function makeContext(options: ContextOptions = {}) {
  const calls: RecordedCall[] = []
  const state: { data: SessionData, cleared: number, oauth: unknown[] } = {
    data: { at: 'at', rt: 'rt', exp: Number.MAX_SAFE_INTEGER, mfa: pendingMfa(), pk: { ticket: 'server-only-ticket', exp: Number.MAX_SAFE_INTEGER }, ...options.session },
    cleared: 0,
    oauth: []
  }
  const respond = options.respond ?? defaultRespond
  const record = (via: RecordedCall['via'], call: Record<string, unknown>) => {
    const entry = { ...call, via } as RecordedCall
    calls.push(entry)
    return respond(entry)
  }
  const env = { turnstile: options.turnstile, allowedOrigins: ['http://localhost:3001'] } as OpContext['env']
  const runtime = {
    loginLimiter: { consume: () => ({ allowed: options.limiterAllowed ?? true, retryAfterSeconds: 7 }) },
    upstream: {
      request: async (call: Record<string, unknown>) => {
        const body = record('trusted', call)
        return { status: 200, body, requestId: 'req' }
      }
    }
  } as unknown as OpContext['runtime']
  const ctx: OpContext = {
    event: {} as OpContext['event'],
    env,
    runtime,
    clientIp: '203.0.113.9',
    now: () => options.now ?? 1_000,
    session: {
      get data() {
        return state.data
      },
      async update(patch: Partial<SessionData>) {
        state.data = { ...state.data, ...patch }
      },
      async clear() {
        state.cleared++
        state.data = {}
      }
    } as unknown as OpContext['session'],
    api: (async (call: AuthedCall) => record('api', call as unknown as Record<string, unknown>)) as OpContext['api'],
    pub: (async (call: PublicCall) => record('pub', call as unknown as Record<string, unknown>)) as OpContext['pub'],
    deviceId: () => 'device-id-cookie-value-0123456789abcdef',
    origin: () => 'http://localhost:3001',
    human: createHumanCheck(env, runtime, '203.0.113.9'),
    beginOAuth: async (flow) => {
      state.oauth.push(flow)
    }
  }
  return { ctx, calls, state }
}
