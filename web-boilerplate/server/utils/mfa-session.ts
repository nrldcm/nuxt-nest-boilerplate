import * as z from 'zod'
import { MFA_METHODS, type MfaContext, type MfaMethodOption } from '../../shared/types/identity-spec'
import type { PendingMfa, SessionStore } from './authed-client'
import { RpcFailure } from './errors'

export const MFA_SESSION_MS = 5 * 60 * 1000

const methodsSchema = z.array(z.object({
  type: z.enum(MFA_METHODS),
  target: z.string().max(120).optional(),
  inApp: z.boolean().optional()
})).min(1).max(MFA_METHODS.length)

export function parseMethods(value: unknown): MfaMethodOption[] | undefined {
  const parsed = methodsSchema.safeParse(value)
  if (!parsed.success) return undefined
  return parsed.data.map(({ type, target, inApp }) => ({ type, ...(target ? { target } : {}), ...(inApp ? { inApp } : {}) }))
}

export function pendingFromBody(body: unknown, kind: PendingMfa['kind'], context: MfaContext, now: number, action?: string): PendingMfa | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const { mfaToken, methods, rememberDeviceDays } = body as { mfaToken?: unknown, methods?: unknown, rememberDeviceDays?: unknown }
  const parsed = parseMethods(methods)
  if (typeof mfaToken !== 'string' || mfaToken.length === 0 || mfaToken.length > 512 || !parsed) return undefined
  const trustDays = kind === 'login' && typeof rememberDeviceDays === 'number' && Number.isInteger(rememberDeviceDays) && rememberDeviceDays > 0 && rememberDeviceDays <= 90 ? rememberDeviceDays : 0
  return { token: mfaToken, kind, context, methods: parsed, ...(kind === 'step_up' && action ? { action } : {}), ...(trustDays ? { trustDays } : {}), exp: now + MFA_SESSION_MS }
}

export function pendingFromFailure(error: unknown, now: number): PendingMfa | undefined {
  if (!(error instanceof RpcFailure) || error.errorCode !== 'mfa_required') return undefined
  return pendingFromBody(error.upstreamBody, 'login', 'login', now)
}

export function readPending(session: SessionStore, now: number): PendingMfa | undefined {
  const pending = session.data.mfa
  return pending && pending.exp > now ? pending : undefined
}

export function requirePending(session: SessionStore, now: number, kind?: PendingMfa['kind']): PendingMfa {
  const pending = readPending(session, now)
  if (!pending || (kind && pending.kind !== kind)) {
    throw new RpcFailure(401, 'This verification expired. Start again.', { errorCode: 'mfa_session_expired' })
  }
  return pending
}

const KEEP_PENDING = new Set(['mfa_invalid', 'otp_expired', 'otp_cooldown', 'mfa_method_unavailable', 'feature_disabled', 'rate_limited', 'passkey_invalid', 'passkey_unknown', 'passkey_not_verified', 'passkey_cloned'])

export async function dropPendingWhenDead(session: SessionStore, error: unknown): Promise<void> {
  if (error instanceof RpcFailure && error.status === 401 && !KEEP_PENDING.has(error.errorCode ?? '') && session.data.mfa) {
    await session.update({ mfa: undefined })
  }
}
