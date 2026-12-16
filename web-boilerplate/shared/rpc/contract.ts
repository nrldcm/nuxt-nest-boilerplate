import * as z from 'zod'
import { MFA_METHODS, STEP_UP_CONTEXTS } from '../types/identity-spec'
import { passwordIssues } from '../validation/password'
import { systemOpAccess, systemOpSchemas, type SystemOpOutputs } from './system-console'
import type {
  Accepted, AccessDecision, AssignableRole, AttributeCatalog, AuditLog, AuditLogsSummary, AuditTrailChangesPage, AuditTrailEntry, AuditTrailFilters, RequestLogRetention, BulkNotificationsResult, EmailChallenge, LinkedIdentity,
  LoginResult, Me, MfaChallenge, MfaEnrollment, MfaPending, MfaStatus, MfaVerifyResult, NotificationCounts, NotificationDetail, NotificationMutation,
  NotificationPage, OAuthProviders, Page, Permission, PhoneChallenge, Policy, RecoveryCodes, RecoveryRequestView, Role, SecuritySettings, SsoClient, SsoClientWithSecret,
  Settings, Passkey, PasskeyList, PasskeyOptions, StepUpStart, SystemStatus, User, UserDevice, SessionList, RevokeOthersResult, ApprovalStarted, ApprovalProgress, PendingApprovals, ApprovalDecisionResult, InAppCode
} from '../types/api'

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be a UUID').transform(v => v.toLowerCase())
const id = z.strictObject({ id: uuid })
const empty = z.strictObject({})
const password = z.string().max(1024).superRefine((value, ctx) => {
  for (const message of passwordIssues(value)) ctx.addIssue({ code: 'custom', message })
})
const totp = z.string().regex(/^\d{6}$/, 'must be a 6-digit code')
/** What `navigator.credentials.create()` or `get()` produced, as @simplewebauthn/browser sends it. The API checks every part. */
const webauthnResponse = z.looseObject({
  id: z.string().min(1).max(512),
  rawId: z.string().min(1).max(1400),
  type: z.literal('public-key'),
  response: z.looseObject({}),
  clientExtensionResults: z.looseObject({}).optional(),
  authenticatorAttachment: z.string().max(30).optional()
})
const passkeyName = z.string().trim().min(1, 'enter a name').max(60, 'must be at most 60 characters')
const email = z.string().trim().toLowerCase().max(320).pipe(z.email('must be a valid email address'))
const personName = z.string().trim().min(1).max(100)
const phone = z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'must be an E.164 number such as +639171234567')
const emailToken = z.string().trim().min(20).max(128).regex(/^[A-Za-z0-9_-]+$/, 'is not a valid token')
const turnstileToken = z.string().min(1).max(2048).optional()
const mfaMethod = z.enum(MFA_METHODS)
const methodList = z.array(mfaMethod).max(MFA_METHODS.length).refine(list => new Set(list).size === list.length, 'must not repeat a method')
const channelPreference = z.strictObject({ inApp: z.boolean(), email: z.boolean(), sms: z.boolean() }).partial()
const category = z.enum(['security', 'account', 'system', 'app'])
const severity = z.enum(['info', 'warning', 'critical'])
const featureKey = z.string().max(64).regex(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/, 'is not a valid feature key')
const contextPolicy = z.strictObject({ required: z.boolean(), allowedMethods: z.array(mfaMethod).min(1).max(MFA_METHODS.length) }).partial()
const isoDate = z.iso.datetime({ offset: true })
const retentionDays = z.number().int().refine(days => days === 0 || (days >= 90 && days <= 3650), 'must be 0 (keep forever) or between 90 and 3650 days')
export const SSO_SCOPES = ['openid', 'profile', 'email', 'roles', 'offline_access', 'api', 'notifications'] as const
const ssoClientName = z.string().trim().min(1, 'enter a name').max(100)
const ssoUris = z.array(z.string().trim().min(1).max(1024)).max(20)
const ssoScopes = z.array(z.enum(SSO_SCOPES)).min(1).refine(list => list.includes('openid'), 'must include openid')
/** A session id as the API issues it: URL-safe letters, digits, "-" and "_". */
const sessionId = z.string().regex(/^[A-Za-z0-9_-]{8,36}$/, 'must be a session id')
const sessionPaging = {
  include: z.enum(['ended']).optional(),
  cursor: z.string().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(50).optional()
}
const deviceName = z.string().trim().min(1, 'enter a name').max(60, 'must be at most 60 characters').regex(/^[^\p{Cc}]+$/u, 'must not contain control characters')
const paging = {
  page: z.number().int().min(1).max(100_000).optional(),
  limit: z.number().int().min(1).max(100).optional()
}
const grant = z.strictObject({
  permission: z.string().min(1).max(64),
  condition: z.unknown().nullable().optional(),
  fields: z.array(z.string().max(64)).min(1).max(20).nullable().optional()
})
const grants = z.array(grant).max(100)
const policyBody = {
  description: z.string().max(500).nullable(),
  effect: z.enum(['allow', 'deny']),
  actions: z.array(z.string().min(1).max(64)).min(1).max(50),
  condition: z.unknown().nullable(),
  fields: z.array(z.string().max(64)).min(1).max(20).nullable(),
  enabled: z.boolean()
}

export const opSchemas = {
  'auth.login': z.strictObject({
    email: z.string().min(1).max(320),
    password: z.string().min(1).max(1024),
    turnstileToken
  }),
  'auth.logout': empty,
  'auth.me': empty,
  'auth.logoutAll': empty,
  'auth.changePassword': z.strictObject({ currentPassword: z.string().min(1).max(1024), newPassword: password }),
  'auth.mfaStatus': empty,
  'auth.mfaEnroll': empty,
  'auth.mfaConfirm': z.strictObject({ code: totp }),
  'auth.mfaRecoveryCodes': empty,
  'auth.mfaDisable': empty,
  'auth.signup': z.strictObject({ email, password, firstName: personName, lastName: personName, phone: phone.optional(), turnstileToken }),
  'auth.verifyEmail': z.strictObject({ token: emailToken }),
  'auth.resendVerification': empty,
  'auth.forgotPassword': z.strictObject({ email, turnstileToken }),
  'auth.resetPassword': z.strictObject({ token: emailToken, newPassword: password }),
  'auth.oauthProviders': empty,
  'auth.oauthStart': z.strictObject({
    provider: z.enum(['google', 'facebook']),
    intent: z.enum(['login', 'link']).default('login'),
    redirect: z.string().max(512).optional()
  }),
  'auth.identities': empty,
  'auth.identityUnlink': id,
  'auth.mfaPending': empty,
  'auth.mfaCancel': empty,
  'auth.mfaChallenge': z.strictObject({ method: z.enum(['sms', 'email']) }),
  'auth.mfaVerify': z.strictObject({
    method: mfaMethod,
    code: z.string().trim().min(1).max(64),
    rememberDevice: z.boolean().optional()
  }).superRefine((value, ctx) => {
    if (value.method !== 'backup' && !/^\d{6}$/.test(value.code)) ctx.addIssue({ code: 'custom', path: ['code'], message: 'must be a 6-digit code' })
  }),
  'passkeys.list': empty,
  'passkeys.registerOptions': empty,
  'passkeys.registerVerify': z.strictObject({ name: passkeyName.optional(), response: webauthnResponse }),
  'passkeys.rename': z.strictObject({ id: uuid, name: passkeyName }),
  'passkeys.remove': id,
  'auth.passkeyOptions': empty,
  'auth.passkeyLogin': z.strictObject({ response: webauthnResponse, rememberDevice: z.boolean().optional() }),
  'auth.mfaPasskeyOptions': empty,
  'auth.mfaPasskeyVerify': z.strictObject({ response: webauthnResponse, rememberDevice: z.boolean().optional() }),
  'auth.approveStart': empty,
  'auth.approveStatus': z.strictObject({ rememberDevice: z.boolean().optional() }),
  'approvals.pending': empty,
  'approvals.approve': z.strictObject({ id: uuid, number: z.number().int().min(10).max(99) }),
  'approvals.deny': id,
  'approvals.block': id,
  'auth.recoveryRequest': z.strictObject({ reason: z.string().trim().min(10, 'must be at least 10 characters').max(1000), turnstileToken }),
  // `action` is what the check is for (the name of the operation that asked). It is only a hint for the other device:
  // the server forwards it only when it is on the list in shared/types/step-up-actions.ts.
  'auth.stepUpStart': z.strictObject({ context: z.enum(STEP_UP_CONTEXTS), action: z.string().max(64).optional() }),
  'auth.emailStart': z.strictObject({ email }),
  'auth.emailVerify': z.strictObject({ email, code: totp }),
  'auth.phoneStart': z.strictObject({ phone }),
  'auth.phoneVerify': z.strictObject({ code: totp }),
  'auth.securitySettings': empty,
  'auth.securitySettingsUpdate': z.strictObject({
    preferences: z.strictObject({ login: methodList, sensitive: methodList }).partial().optional(),
    newDeviceAlerts: z.boolean().optional(),
    notificationPreferences: z.strictObject({ security: channelPreference, account: channelPreference, system: channelPreference, app: channelPreference }).partial().optional()
  }).refine(value => Object.keys(value).length > 0, 'nothing to update'),
  'auth.inappEnable': empty,
  'auth.inappDisable': empty,
  'auth.inappCode': empty,
  'auth.devices': empty,
  'auth.deviceRevoke': id,
  'auth.deviceUntrust': id,
  'auth.deviceBlock': id,
  'auth.deviceUnblock': id,
  'auth.deviceRename': z.strictObject({ id: uuid, name: deviceName.nullable() }),
  'sessions.list': z.strictObject(sessionPaging),
  'sessions.heartbeat': z.strictObject({ active: z.boolean() }),
  'sessions.revoke': z.strictObject({ id: sessionId }),
  'sessions.revokeOthers': empty,

  'status.get': empty,
  'settings.get': empty,
  'settings.update': z.strictObject({
    security: z.strictObject({
      mfa: z.strictObject({
        contexts: z.strictObject({ login: contextPolicy, sensitive: contextPolicy }).partial(),
        rememberDeviceDays: z.number().int().min(0).max(90)
      }).partial()
    }).partial(),
    signup: z.strictObject({ enabled: z.boolean(), requireApproval: z.boolean(), requireEmailVerification: z.boolean() }).partial(),
    notifications: z.strictObject({
      newDeviceAlerts: z.boolean(),
      allowUserOptOut: z.boolean(),
      onboardingSms: z.boolean(),
      inApp: z.boolean(),
      email: z.boolean(),
      sms: z.boolean()
    }).partial(),
    features: z.record(featureKey, z.strictObject({
      enabled: z.boolean(),
      message: z.string().trim().max(300).optional(),
      until: isoDate.nullable().optional()
    })),
    maintenance: z.strictObject({
      enabled: z.boolean(),
      message: z.string().trim().min(1).max(500),
      startsAt: isoDate.nullable(),
      endsAt: isoDate.nullable(),
      allowRoles: z.array(z.string().trim().min(1).max(50)).max(20)
    }).partial()
  }).partial(),

  /** Days audit data is kept: 0 keeps it forever, otherwise 90 to 3650. The API checks the same limits. */
  'settings.updateRetention': z.strictObject({ auditTrailDays: retentionDays, auditLogsDays: retentionDays }).partial().refine(v => Object.keys(v).length > 0, 'nothing to update'),

  'notifications.list': z.strictObject({
    box: z.enum(['inbox', 'archived', 'all']).optional(),
    unread: z.boolean().optional(),
    category: category.optional(),
    severity: severity.optional(),
    cursor: z.string().min(1).max(200).optional(),
    limit: z.number().int().min(1).max(50).optional()
  }),
  'notifications.counts': empty,
  'notifications.get': id,
  'notifications.patch': z.strictObject({ id: uuid, read: z.boolean().optional(), archived: z.boolean().optional() })
    .refine(value => value.read !== undefined || value.archived !== undefined, 'send read and/or archived'),
  'notifications.remove': id,
  'notifications.bulk': z.strictObject({
    ids: z.array(uuid).min(1).max(100),
    action: z.enum(['read', 'unread', 'archive', 'unarchive', 'delete'])
  }),
  'notifications.readAll': z.strictObject({ category: category.optional() }),
  'notifications.archiveRead': empty,

  'users.list': z.strictObject({
    ...paging,
    search: z.string().trim().min(1).max(100).optional(),
    status: z.enum(['active', 'suspended', 'pending']).optional(),
    department: z.string().trim().min(1).max(100).optional(),
    sort: z.enum(['createdAt', 'email', 'lastName']).optional(),
    order: z.enum(['asc', 'desc']).optional()
  }),
  'users.get': id,
  'users.assignableRoles': empty,
  'users.create': z.strictObject({
    email: z.string().min(1).max(320),
    password,
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    department: z.string().trim().min(1).max(100).nullable().optional(),
    status: z.enum(['active', 'pending']).optional(),
    roleIds: z.array(uuid).max(20).optional()
  }),
  'users.update': z.strictObject({
    id: uuid,
    email: z.string().min(1).max(320).optional(),
    firstName: z.string().trim().min(1).max(100).optional(),
    lastName: z.string().trim().min(1).max(100).optional(),
    department: z.string().trim().min(1).max(100).nullable().optional()
  }),
  'users.setStatus': z.strictObject({ id: uuid, status: z.enum(['active', 'suspended', 'pending']) }),
  'users.unlock': id,
  'users.revokeSessions': id,
  'users.sessions': z.strictObject({ id: uuid, ...sessionPaging }),
  'users.revokeSession': z.strictObject({ id: uuid, sid: sessionId }),
  'users.setRoles': z.strictObject({ id: uuid, roleIds: z.array(uuid).max(20) }),
  'users.resetPassword': z.strictObject({ id: uuid, newPassword: password }),
  'users.delete': id,
  'users.approve': z.strictObject({
    id: uuid,
    roleIds: z.array(uuid).min(1).max(20).refine(ids => new Set(ids).size === ids.length, 'must not contain duplicates'),
    department: z.string().trim().min(1).max(100).nullable().optional()
  }),
  'users.reject': z.strictObject({ id: uuid, reason: z.string().trim().min(1).max(500).optional() }),
  'recovery.list': z.strictObject({ ...paging, status: z.enum(['open', 'approved', 'rejected', 'expired']).optional() }),
  'recovery.approve': id,
  'recovery.reject': id,

  'roles.list': empty,
  'roles.get': id,
  'roles.create': z.strictObject({
    name: z.string().trim().min(2).max(64),
    description: z.string().max(255).nullable().optional(),
    level: z.number().int().min(1).max(999),
    grants: grants.optional()
  }),
  'roles.update': z.strictObject({
    id: uuid,
    description: z.string().max(255).nullable().optional(),
    level: z.number().int().min(1).max(999).optional()
  }),
  'roles.updateGrants': z.strictObject({ id: uuid, grants }),
  'roles.delete': id,

  'ssoClients.list': empty,
  'ssoClients.get': id,
  'ssoClients.create': z.strictObject({
    name: ssoClientName,
    type: z.enum(['confidential', 'public']),
    redirectUris: ssoUris.min(1, 'add at least one redirect URI'),
    postLogoutRedirectUris: ssoUris.optional(),
    allowedScopes: ssoScopes,
    enabled: z.boolean().optional()
  }),
  'ssoClients.update': z.strictObject({
    id: uuid,
    name: ssoClientName.optional(),
    redirectUris: ssoUris.min(1, 'add at least one redirect URI').optional(),
    postLogoutRedirectUris: ssoUris.optional(),
    allowedScopes: ssoScopes.optional(),
    enabled: z.boolean().optional()
  }),
  'ssoClients.rotateSecret': id,
  'ssoClients.delete': id,

  'permissions.list': empty,

  'policies.list': z.strictObject({ ...paging, effect: z.enum(['allow', 'deny']).optional(), enabled: z.boolean().optional() }),
  'policies.get': id,
  'policies.create': z.strictObject({
    name: z.string().trim().min(2).max(100),
    description: policyBody.description.optional(),
    effect: policyBody.effect,
    actions: policyBody.actions,
    condition: policyBody.condition.optional(),
    fields: policyBody.fields.optional(),
    enabled: policyBody.enabled.optional()
  }),
  'policies.update': z.strictObject({
    id: uuid,
    description: policyBody.description.optional(),
    effect: policyBody.effect.optional(),
    actions: policyBody.actions.optional(),
    condition: policyBody.condition.optional(),
    fields: policyBody.fields.optional(),
    enabled: policyBody.enabled.optional()
  }),
  'policies.delete': id,
  'policies.attributes': empty,
  'policies.simulate': z.strictObject({
    userId: uuid,
    action: z.string().min(1).max(64),
    resourceId: uuid.optional(),
    resource: z.record(z.string().max(64), z.union([z.string().max(256), z.number(), z.boolean(), z.null()])).optional(),
    environment: z.strictObject({
      ip: z.string().max(64).optional(),
      hour: z.number().int().min(0).max(23).optional(),
      dayOfWeek: z.number().int().min(0).max(6).optional(),
      localHour: z.number().int().min(0).max(23).optional(),
      localDay: z.number().int().min(0).max(6).optional()
    }).optional()
  }),

  'auditTrail.list': z.strictObject({
    ...paging,
    actorId: uuid.optional(),
    action: z.string().trim().max(100).optional(),
    resourceType: z.string().trim().max(50).optional(),
    resourceId: z.string().trim().max(100).optional(),
    outcome: z.enum(['success', 'denied', 'failure']).optional(),
    requestId: z.string().trim().max(64).optional(),
    from: isoDate.optional(),
    to: isoDate.optional()
  }),
  'auditTrail.get': id,
  'auditTrail.changes': z.strictObject({
    ...paging,
    person: z.string().trim().min(2).max(100).optional(),
    personId: uuid.optional(),
    type: z.string().trim().max(50).optional(),
    action: z.string().trim().max(100).optional(),
    outcome: z.enum(['success', 'denied', 'failure']).optional(),
    from: isoDate.optional(),
    to: isoDate.optional()
  }),
  'auditTrail.filters': empty,
  'auditLogs.list': z.strictObject({
    ...paging,
    from: isoDate.optional(),
    to: isoDate.optional(),
    userId: uuid.optional(),
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']).optional(),
    statusCode: z.number().int().min(100).max(599).optional(),
    statusClass: z.enum(['1xx', '2xx', '3xx', '4xx', '5xx']).optional(),
    path: z.string().trim().min(1).max(200).optional(),
    route: z.string().trim().max(255).optional(),
    ip: z.string().trim().max(64).optional(),
    requestId: z.string().trim().max(64).optional(),
    minDurationMs: z.number().int().min(0).optional()
  }),
  'auditLogs.get': id,
  'auditLogs.summary': z.strictObject({ from: isoDate.optional(), to: isoDate.optional(), userId: uuid.optional() }),
  'auditLogs.retention': empty,

  ...systemOpSchemas
} as const

export type OpName = keyof typeof opSchemas
export type OpInput<K extends OpName> = z.input<(typeof opSchemas)[K]>
export type OpParsed<K extends OpName> = z.output<(typeof opSchemas)[K]>

type None = undefined

export interface OpOutputs extends SystemOpOutputs {
  'auth.login': LoginResult
  'auth.logout': None
  'auth.me': Me
  'auth.logoutAll': None
  'auth.changePassword': None
  'auth.mfaStatus': MfaStatus
  'auth.mfaEnroll': MfaEnrollment
  'auth.mfaConfirm': RecoveryCodes
  'auth.mfaRecoveryCodes': RecoveryCodes
  'auth.mfaDisable': None
  'auth.signup': Accepted
  'auth.verifyEmail': None
  'auth.resendVerification': None
  'auth.forgotPassword': Accepted
  'auth.resetPassword': None
  'auth.oauthProviders': OAuthProviders
  'auth.oauthStart': { authorizationUrl: string }
  'auth.identities': LinkedIdentity[]
  'auth.identityUnlink': None
  'auth.mfaPending': MfaPending | null
  'auth.mfaCancel': None
  'auth.mfaChallenge': MfaChallenge
  'auth.mfaVerify': MfaVerifyResult
  'auth.recoveryRequest': Accepted
  'auth.stepUpStart': StepUpStart
  'passkeys.list': PasskeyList
  'passkeys.registerOptions': PasskeyOptions
  'passkeys.registerVerify': Passkey
  'passkeys.rename': Passkey
  'passkeys.remove': None
  'auth.passkeyOptions': PasskeyOptions
  'auth.passkeyLogin': LoginResult
  'auth.mfaPasskeyOptions': PasskeyOptions
  'auth.mfaPasskeyVerify': MfaVerifyResult
  'auth.approveStart': ApprovalStarted
  'auth.approveStatus': ApprovalProgress
  'approvals.pending': PendingApprovals
  'approvals.approve': ApprovalDecisionResult
  'approvals.deny': ApprovalDecisionResult
  'approvals.block': ApprovalDecisionResult
  'auth.emailStart': EmailChallenge
  'auth.emailVerify': { email: string }
  'auth.phoneStart': PhoneChallenge
  'auth.phoneVerify': { phone: string }
  'auth.securitySettings': SecuritySettings
  'auth.securitySettingsUpdate': SecuritySettings
  'auth.inappEnable': { enabled: boolean }
  'auth.inappDisable': { enabled: boolean }
  'auth.inappCode': InAppCode
  'auth.devices': UserDevice[]
  'auth.deviceRevoke': None
  'auth.deviceRename': UserDevice
  'auth.deviceUntrust': None
  'auth.deviceBlock': None
  'auth.deviceUnblock': None
  'sessions.list': SessionList
  /** `recorded` is false when nothing was sent, for example because the access token had already run out. */
  'sessions.heartbeat': { recorded: boolean }
  'sessions.revoke': None
  'sessions.revokeOthers': RevokeOthersResult
  'status.get': SystemStatus
  'settings.get': Settings
  'settings.update': Settings
  'settings.updateRetention': Settings
  'notifications.list': NotificationPage
  'notifications.counts': NotificationCounts
  'notifications.get': NotificationDetail
  'notifications.patch': NotificationMutation
  'notifications.remove': NotificationMutation
  'notifications.bulk': BulkNotificationsResult
  'notifications.readAll': NotificationMutation
  'notifications.archiveRead': NotificationMutation
  'users.approve': User
  'users.reject': None
  'recovery.list': Page<RecoveryRequestView>
  'recovery.approve': None
  'recovery.reject': None
  'users.list': Page<User>
  'users.get': User
  'users.assignableRoles': AssignableRole[]
  'users.create': User
  'users.update': User
  'users.setStatus': User
  'users.unlock': User
  'users.revokeSessions': None
  'users.sessions': SessionList
  'users.revokeSession': None
  'users.setRoles': User
  'users.resetPassword': None
  'users.delete': None
  'roles.list': Role[]
  'roles.get': Role
  'roles.create': Role
  'roles.update': Role
  'roles.updateGrants': Role
  'roles.delete': None
  'ssoClients.list': SsoClient[]
  'ssoClients.get': SsoClient
  'ssoClients.create': SsoClientWithSecret
  'ssoClients.update': SsoClient
  'ssoClients.rotateSecret': SsoClientWithSecret
  'ssoClients.delete': None
  'permissions.list': Permission[]
  'policies.list': Page<Policy>
  'policies.get': Policy
  'policies.create': Policy
  'policies.update': Policy
  'policies.delete': None
  'policies.attributes': AttributeCatalog
  'policies.simulate': AccessDecision
  'auditTrail.list': Page<AuditTrailEntry>
  'auditTrail.get': AuditTrailEntry
  'auditTrail.changes': AuditTrailChangesPage
  'auditTrail.filters': AuditTrailFilters
  'auditLogs.list': Page<AuditLog>
  'auditLogs.get': AuditLog
  'auditLogs.summary': AuditLogsSummary
  'auditLogs.retention': RequestLogRetention
}

export type OpOutput<K extends OpName> = OpOutputs[K]

export type OpAccess = 'public' | 'session' | (string & {})

export const opAccess: Record<OpName, OpAccess> = {
  'auth.login': 'public',
  'auth.logout': 'public',
  'auth.me': 'session',
  'auth.logoutAll': 'session',
  'auth.changePassword': 'session',
  'auth.mfaStatus': 'session',
  'auth.mfaEnroll': 'session',
  'auth.mfaConfirm': 'session',
  'auth.mfaRecoveryCodes': 'session',
  'auth.mfaDisable': 'session',
  'auth.signup': 'public',
  'auth.verifyEmail': 'public',
  'auth.resendVerification': 'session',
  'auth.forgotPassword': 'public',
  'auth.resetPassword': 'public',
  'auth.oauthProviders': 'public',
  'auth.oauthStart': 'public',
  'auth.identities': 'session',
  'auth.identityUnlink': 'session',
  'auth.mfaPending': 'public',
  'auth.mfaCancel': 'public',
  'auth.mfaChallenge': 'public',
  'auth.mfaVerify': 'public',
  'auth.recoveryRequest': 'public',
  'auth.stepUpStart': 'session',
  'passkeys.list': 'session',
  'passkeys.registerOptions': 'session',
  'passkeys.registerVerify': 'session',
  'passkeys.rename': 'session',
  'passkeys.remove': 'session',
  'auth.passkeyOptions': 'public',
  'auth.passkeyLogin': 'public',
  'auth.mfaPasskeyOptions': 'public',
  'auth.mfaPasskeyVerify': 'public',
  'auth.approveStart': 'public',
  'auth.approveStatus': 'public',
  'approvals.pending': 'session',
  'approvals.approve': 'session',
  'approvals.deny': 'session',
  'approvals.block': 'session',
  'auth.emailStart': 'session',
  'auth.emailVerify': 'session',
  'auth.phoneStart': 'session',
  'auth.phoneVerify': 'session',
  'auth.securitySettings': 'session',
  'auth.securitySettingsUpdate': 'session',
  'auth.inappEnable': 'session',
  'auth.inappDisable': 'session',
  'auth.inappCode': 'session',
  'auth.devices': 'session',
  'auth.deviceRevoke': 'session',
  'auth.deviceRename': 'session',
  'auth.deviceUntrust': 'session',
  'auth.deviceBlock': 'session',
  'auth.deviceUnblock': 'session',
  'sessions.list': 'session',
  'sessions.heartbeat': 'session',
  'sessions.revoke': 'session',
  'sessions.revokeOthers': 'session',
  'status.get': 'public',
  'settings.get': 'settings:read',
  'settings.update': 'settings:update',
  'settings.updateRetention': 'settings:update',
  'notifications.list': 'session',
  'notifications.counts': 'session',
  'notifications.get': 'session',
  'notifications.patch': 'session',
  'notifications.remove': 'session',
  'notifications.bulk': 'session',
  'notifications.readAll': 'session',
  'notifications.archiveRead': 'session',
  'users.list': 'users:read',
  'users.get': 'users:read',
  'users.assignableRoles': 'users:create|users:assign-roles',
  'users.create': 'users:create',
  'users.update': 'users:update',
  'users.setStatus': 'users:manage-status',
  'users.unlock': 'users:manage-status',
  'users.revokeSessions': 'users:manage-status',
  'users.sessions': 'users:read',
  'users.revokeSession': 'users:revoke-sessions',
  'users.setRoles': 'users:assign-roles',
  'users.resetPassword': 'users:reset-password',
  'users.delete': 'users:delete',
  'users.approve': 'users:approve',
  'users.reject': 'users:approve',
  'recovery.list': 'users:reset-mfa',
  'recovery.approve': 'users:reset-mfa',
  'recovery.reject': 'users:reset-mfa',
  'roles.list': 'roles:read',
  'roles.get': 'roles:read',
  'roles.create': 'roles:create',
  'roles.update': 'roles:update',
  'roles.updateGrants': 'roles:update',
  'roles.delete': 'roles:delete',
  'ssoClients.list': 'sso-clients:read',
  'ssoClients.get': 'sso-clients:read',
  'ssoClients.create': 'sso-clients:manage',
  'ssoClients.update': 'sso-clients:manage',
  'ssoClients.rotateSecret': 'sso-clients:manage',
  'ssoClients.delete': 'sso-clients:manage',
  'permissions.list': 'permissions:read',
  'policies.list': 'policies:read',
  'policies.get': 'policies:read',
  'policies.create': 'policies:create',
  'policies.update': 'policies:update',
  'policies.delete': 'policies:delete',
  'policies.attributes': 'policies:read|roles:read',
  'policies.simulate': 'policies:simulate',
  'auditTrail.list': 'audit-trail:read',
  'auditTrail.get': 'audit-trail:read',
  'auditTrail.changes': 'audit-trail:read',
  'auditTrail.filters': 'audit-trail:read',
  'auditLogs.list': 'audit-logs:read',
  'auditLogs.get': 'audit-logs:read',
  'auditLogs.summary': 'audit-logs:read',
  'auditLogs.retention': 'audit-logs:read',

  ...systemOpAccess
}

export const publicOps: readonly OpName[] = (Object.keys(opAccess) as OpName[]).filter(name => opAccess[name] === 'public')

export type RpcEnvelope
  = | { ok: true, data: unknown }
    | { ok: false, status: number, message: string | string[], errorCode?: string, requestId?: string, details?: Record<string, unknown> }

export interface RpcCall {
  op: string
  input?: unknown
}

export interface RpcRequestPayload {
  calls: RpcCall[]
  rk: { kty: 'EC', crv: 'P-256', x: string, y: string, kid: string }
}

export interface RpcResponsePayload {
  results: RpcEnvelope[]
}

export const RPC_MAX_BATCH = 20

export const RPC_PATH = '/_rpc'
export const RPC_KEY_PATH = '/_rpc/key'
export const RPC_HEADER = 'x-rpc'
export const RPC_CONTENT_TYPE = 'application/jose'
