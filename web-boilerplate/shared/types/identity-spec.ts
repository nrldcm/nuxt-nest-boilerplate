export const MFA_METHODS = ['sms', 'email', 'totp', 'backup', 'approve', 'passkey', 'inapp'] as const
export const MFA_CONTEXTS = ['login', 'sensitive'] as const
export const STEP_UP_CONTEXTS = ['sensitive'] as const

export type MfaMethod = (typeof MFA_METHODS)[number]
export type MfaContext = (typeof MFA_CONTEXTS)[number]
export type StepUpContext = (typeof STEP_UP_CONTEXTS)[number]

export interface MfaMethodOption {
  type: MfaMethod
  target?: string
  /** On `totp`: the code shown inside the app works as well. */
  inApp?: boolean
}

export interface MfaPending {
  kind: 'login' | 'step_up'
  context: MfaContext
  methods: MfaMethodOption[]
  /** Days this device can be trusted for after the code; 0 when that is not offered. */
  trustDays: number
}

export interface MfaChallenge {
  method: MfaMethod
  target?: string
  resendAfterSeconds: number
  expiresInSeconds: number
}

export type LoginResult
  = | { status: 'authenticated', me: import('./api').Me }
    | { status: 'mfa_required', methods: MfaMethodOption[], trustDays: number }

export type MfaVerifyResult
  = | { status: 'authenticated', me: import('./api').Me }
    | { status: 'stepped_up', context: StepUpContext }

export type StepUpStart
  = | { required: false }
    | { required: true, context: StepUpContext, methods: MfaMethodOption[] }

/** A passkey of the signed-in person. The key itself never leaves the server. */
export interface Passkey {
  id: string
  name: string
  createdAt: string
  lastUsedAt: string | null
  /** multiDevice: a passkey that syncs between the person's devices. */
  deviceType: 'singleDevice' | 'multiDevice'
  backedUp: boolean
  transports: string[]
}

export interface PasskeyList {
  items: Passkey[]
}

/** The options for `startRegistration()` or `startAuthentication()` of @simplewebauthn/browser, as the API made them. */
export interface PasskeyOptions {
  options: { challenge: string, [key: string]: unknown }
}

/** What the waiting screen of "Approve on another device" learns: the number to show, and how the request ended. */
export interface ApprovalStarted {
  number: number
  expiresInSeconds: number
  pollAfterSeconds: number
}

export type ApprovalProgress
  = | { status: 'pending', number: number, expiresInSeconds: number }
    | { status: 'denied' | 'blocked' | 'expired' }
    | { status: 'authenticated', me: import('./api').Me }
    | { status: 'stepped_up', context: StepUpContext }

/** A sign-in waiting for an answer on a device where the person is already signed in. */
export interface PendingApproval {
  id: string
  kind: 'login' | 'step_up'
  /** Step-up only: what the other device wants to do (a key of shared/types/step-up-actions.ts), null when it is not a known one. */
  action: string | null
  /** Step-up only: the same, in plain words ("Make a sensitive change" when it is not known). Null for a sign-in. */
  actionLabel: string | null
  /** From a single sign-on app: the sentence it gave about what is confirmed ("Send ₱1,500.00 to Maria Santos"). Only ever shown together with `app`. */
  summary?: string | null
  /** The single sign-on app that asks, named as registered (never taken from the request). */
  app?: { name: string } | null
  createdAt: string
  expiresAt: string
  device: { browser: string, os: string, type: string, label: string }
  ip: string | null
  location: { label: string } | null
  /** The real number and two others: the person picks the one the new device shows. */
  choices: number[]
  /** Typed on the sign-in screen when the two devices cannot reach each other in time. */
  code: string
}

export interface PendingApprovals {
  items: PendingApproval[]
  serverTime: string
}

export type ApprovalDecisionResult = { status: 'approved' | 'denied' | 'blocked' }

export type MfaPreferences = Partial<Record<MfaContext, MfaMethod[]>>

export interface NotificationChannelPreference {
  inApp: boolean
  email: boolean
  sms: boolean
}

export type NotificationPreferenceMap = Record<'security' | 'account' | 'system', NotificationChannelPreference>

export interface SecuritySettings {
  preferences: Record<MfaContext, MfaMethod[]>
  /** Whether the person saved their own order; false follows the organization. */
  ownOrder: Record<MfaContext, boolean>
  newDeviceAlerts: boolean
  /** The in-app authenticator: whether the person switched it on, and whether the organization and the feature switch allow it. */
  inappAuthenticator: { enabled: boolean, available: boolean }
  notificationPreferences: NotificationPreferenceMap
  enrolled: Record<MfaMethod, boolean>
  available: Record<MfaMethod, boolean>
  allowed: Record<MfaContext, MfaMethod[]>
  rememberDeviceDays: number
  organization: { allowUserOptOut: boolean, newDeviceAlerts: boolean, inApp: boolean, email: boolean, sms: boolean }
}

/** The code this session shows now (6 digits, changes every `periodSeconds`). Never stored or logged. */
export interface InAppCode {
  code: string
  expiresInSeconds: number
  periodSeconds: number
}

export interface UserDevice {
  id: string
  label: string
  /** The name the person gave it; null while the automatic name is used. */
  name: string | null
  lastIp: string | null
  firstSeenAt: string
  lastSeenAt: string
  browser: string | null
  os: string | null
  deviceType: 'desktop' | 'mobile' | 'tablet' | 'other'
  location: { label: string } | null
  trusted: boolean
  trustedUntil: string | null
  blocked: boolean
  blockedAt: string | null
  current: boolean
}

export interface EmailChallenge {
  target: string
  resendAfterSeconds: number
  expiresInSeconds: number
}

export interface PhoneChallenge {
  target: string
  resendAfterSeconds: number
  expiresInSeconds: number
}

export interface NotificationDetails {
  occurredAt?: string
  requestId?: string
  auditId?: string
  device?: { browser?: string, os?: string, type?: string, label?: string }
  ip?: string
  location?: string
  actor?: { name: string, role?: string }
  changes?: Record<string, unknown>
  attempts?: { count: number, firstAt: string, lastAt: string, recent: Array<{ at: string, ip?: string, device?: string }> }
  actions?: string[]
}
