export interface FeatureMeta {
  label: string
  off: string
  group: 'access' | 'login' | 'mfa' | 'messages'
}

export const FEATURE_CATALOG: Record<string, FeatureMeta> = {
  'auth.signup': { label: 'Sign-up', off: 'People see that sign-up is temporarily unavailable. The Create account link is hidden.', group: 'access' },
  'auth.password-reset': { label: 'Forgot password', off: 'The Forgot password link is hidden, and reset links from emails show a temporarily unavailable page.', group: 'access' },
  'auth.password': { label: 'Password sign-in', off: 'The email and password form is replaced by a notice. Social sign-in still works if it is on.', group: 'login' },
  'auth.social.google': { label: 'Google sign-in', off: 'The Google button is hidden and people are pointed to other ways to sign in.', group: 'login' },
  'auth.social.facebook': { label: 'Facebook sign-in', off: 'The Facebook button is hidden and people are pointed to other ways to sign in.', group: 'login' },
  'auth.passkey': { label: 'Sign in with a passkey', off: 'The Sign in with a passkey button and the passkey choice in the email field are hidden. People who already have passkeys sign in another way.', group: 'login' },
  'auth.recovery': { label: 'Account recovery', off: 'The Lost access to all methods link is hidden and requests cannot be sent.', group: 'login' },
  'mfa.sms': { label: 'SMS codes', off: 'Text message codes are not offered. People are moved to their next method.', group: 'mfa' },
  'mfa.email': { label: 'Email codes', off: 'Email codes are not offered. People are moved to their next method.', group: 'mfa' },
  'mfa.totp': { label: 'Authenticator app codes', off: 'Authenticator codes are not offered. People are moved to their next method.', group: 'mfa' },
  'mfa.approve': { label: 'Approve on another device', off: 'People can no longer approve a sign-in from a device they are already signed in on. They are moved to their next method.', group: 'mfa' },
  'mfa.passkey': { label: 'Passkeys as a second step', off: 'Passkeys are not offered as a second step or before sensitive actions. People are moved to their next method.', group: 'mfa' },
  'mfa.inapp': { label: 'In-app authenticator', off: 'The code next to the notification bell is hidden and cannot be used to sign in or confirm a change. People who turned it on are moved to their next method.', group: 'mfa' },
  'mfa.backup': { label: 'Backup codes', off: 'Backup codes are not offered. People are moved to their next method.', group: 'mfa' },
  'notifications.email': { label: 'Email notifications', off: 'Emails wait in a queue and are sent once this is switched back on.', group: 'messages' },
  'notifications.sms': { label: 'Text message notifications', off: 'Texts wait in a queue and are sent once this is switched back on.', group: 'messages' }
}

export const FEATURE_GROUPS: ReadonlyArray<{ id: FeatureMeta['group'] | 'other', title: string }> = [
  { id: 'access', title: 'Account access' },
  { id: 'login', title: 'Signing in' },
  { id: 'mfa', title: 'Two-step verification methods' },
  { id: 'messages', title: 'Messages' },
  { id: 'other', title: 'Other features' }
]

export function featureLabel(key: string): string {
  return FEATURE_CATALOG[key]?.label ?? key
}

export function featureOffText(key: string): string {
  return FEATURE_CATALOG[key]?.off ?? 'People see that this feature is temporarily unavailable.'
}

export function toLocalInput(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function fromLocalInput(value: string): string | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export interface FeatureDraft {
  enabled: boolean
  message: string
  until: string
}

export function featureUpdates(
  draft: Readonly<Record<string, FeatureDraft>>,
  current: Readonly<Record<string, { enabled: boolean, message?: string, until?: string | null }>>
): Record<string, { enabled: boolean, message?: string, until?: string | null }> {
  const out: Record<string, { enabled: boolean, message?: string, until?: string | null }> = {}
  for (const [key, value] of Object.entries(draft)) {
    const was = current[key]
    const next = { enabled: value.enabled, ...(value.message.trim() ? { message: value.message.trim() } : {}), until: fromLocalInput(value.until) }
    const same = (was?.enabled ?? true) === next.enabled
      && (was?.message ?? '') === (next.message ?? '')
      && (was?.until ?? null) === next.until
    if (!same) out[key] = next
  }
  return out
}
