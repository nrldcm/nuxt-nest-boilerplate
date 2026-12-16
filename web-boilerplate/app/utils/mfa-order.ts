import { MFA_METHODS, type MfaMethod } from '#shared/types/identity-spec'

export const METHOD_LABELS: Record<MfaMethod, string> = {
  sms: 'SMS',
  email: 'Email',
  totp: 'Authenticator',
  backup: 'Backup codes',
  approve: 'Approve on another device',
  passkey: 'Passkey',
  inapp: 'Authenticator'
}

export const METHOD_HINTS: Record<MfaMethod, string> = {
  sms: 'A code sent to your verified phone number',
  email: 'A code sent to your verified email',
  totp: 'A 6-digit code from your authenticator app',
  backup: 'One of your single-use backup codes',
  approve: 'Approve this sign-in on a device where you are already signed in',
  passkey: 'Your fingerprint, face, PIN or a security key',
  inapp: 'The code shown in the app on another device where you are signed in'
}

export const METHOD_ICONS: Record<MfaMethod, string> = {
  sms: 'i-lucide-smartphone',
  email: 'i-lucide-mail',
  totp: 'i-lucide-shield-check',
  backup: 'i-lucide-key-round',
  approve: 'i-lucide-monitor-smartphone',
  passkey: 'i-lucide-fingerprint',
  inapp: 'i-lucide-shield-ellipsis'
}

/**
 * The authenticator app and the in-app authenticator are one thing to a person (the in-app code only saves opening the phone),
 * so every list shows one "Authenticator", `totp`. The API still stores both.
 */
export const LISTED_METHODS: readonly MfaMethod[] = MFA_METHODS.filter(method => method !== 'inapp')

export function mergeAuthenticators(methods: readonly MfaMethod[]): MfaMethod[] {
  return [...new Set(methods.map(method => method === 'inapp' ? 'totp' : method))]
}

export function splitAuthenticators(methods: readonly MfaMethod[]): MfaMethod[] {
  return methods.flatMap(method => method === 'totp' ? ['totp', 'inapp'] as MfaMethod[] : [method])
}

export function normalizeOrder(
  order: readonly MfaMethod[] | undefined,
  allowed: readonly MfaMethod[],
  enrolled: Readonly<Partial<Record<MfaMethod, boolean>>>
): MfaMethod[] {
  const usable = (method: MfaMethod) => allowed.includes(method) && enrolled[method] === true
  const seen = new Set<MfaMethod>()
  const result: MfaMethod[] = []
  for (const method of order ?? []) {
    if (usable(method) && !seen.has(method)) {
      seen.add(method)
      result.push(method)
    }
  }
  return result
}

export function remainingMethods(order: readonly MfaMethod[], allowed: readonly MfaMethod[], enrolled: Readonly<Partial<Record<MfaMethod, boolean>>>): MfaMethod[] {
  return MFA_METHODS.filter(method => allowed.includes(method) && enrolled[method] === true && !order.includes(method))
}

export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list]
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item!)
  return next
}

export function sameOrder(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}
