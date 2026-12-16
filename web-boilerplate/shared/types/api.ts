import type { NotificationDetails } from './identity-spec'
import type { components } from '../api/schema'

type Schemas = components['schemas']

export type User = Schemas['User']
export type UserStatus = User['status']
export type RoleSummary = Schemas['RoleSummary']
export type Role = Schemas['Role']
export type SsoClient = Schemas['SsoClient']
export type SsoClientWithSecret = Schemas['SsoClientWithSecret']
export type AssignableRole = Schemas['AssignableRole']
export type Permission = Schemas['Permission']
export type Policy = Schemas['Policy']
export type PolicyEffect = Policy['effect']
export type AttributeCatalog = Schemas['AttributeCatalog']
export type AttributeDefinition = AttributeCatalog['subject'][number]
export type AccessDecision = Schemas['AccessDecision']
export type EffectiveGrant = Schemas['EffectiveGrant']
export type Me = Schemas['Me']
export type MfaStatus = Schemas['MfaStatus']
export type MfaEnrollment = Schemas['MfaEnrollment']
export type RecoveryCodes = Schemas['RecoveryCodes']
export type AuditTrailEntry = Schemas['AuditTrailEntry']
export type AuditOutcome = AuditTrailEntry['outcome']
export type AuditTrailChangesPage = Schemas['AuditTrailChangesPage']
export type AuditTrailChange = Schemas['AuditTrailChange']
export type AuditTrailChangeField = AuditTrailChange['changes'][number]
export type AuditTrailFilters = Schemas['AuditTrailFilters']
export type RequestLogRetention = Schemas['RequestLogRetention']
export type RetentionSettings = Schemas['RetentionSettings']
export type AuditLog = Schemas['AuditLog']
export type AuditLogsSummary = Schemas['AuditLogsSummary']
export type Count = AuditLogsSummary['byStatusClass'][number]
export type ErrorBody = Schemas['ErrorResponse']
export type Accepted = Schemas['Accepted']
export type OAuthProviders = Schemas['OAuthProviders']
export type OAuthProvider = OAuthProviders['providers'][number]
export type LinkedIdentity = Schemas['LinkedIdentity']
export type RecoveryRequestView = Schemas['RecoveryRequestView']
export type RecoveryRequestStatus = RecoveryRequestView['status']
export type Settings = Schemas['SettingsWithCatalog']
export type MfaPolicy = Schemas['MfaPolicy']
export type SignupSettings = Schemas['SignupSettings']
export type NotificationSettings = Schemas['NotificationSettings']
export type FeatureSwitches = Schemas['FeatureSwitches']
export type MaintenanceSettings = Schemas['Maintenance']
export type SettingsUpdate = Schemas['UpdateSettingsRequest']
export type NotificationPage = Schemas['NotificationPage']
export type NotificationSummary = NotificationPage['items'][number]
export type NotificationCategory = NotificationSummary['category']
export type NotificationSeverity = NotificationSummary['severity']
export type NotificationCounts = Schemas['NotificationCounts']
export type NotificationDetail = Omit<Schemas['NotificationDetail'], 'details'> & { details: NotificationDetails | null }
export type NotificationMutation = Schemas['NotificationMutationResult']
export type BulkNotificationsResult = Schemas['BulkNotificationsResult']
export type BulkAction = Schemas['BulkNotificationsRequest']['action']
export type SessionList = Schemas['SessionList']
export type Session = Schemas['Session']
export type SessionStatus = Session['status']
export type SessionEndReason = NonNullable<Session['endReason']>
export type RevokeOthersResult = Schemas['RevokeOtherSessionsResult']
export type SystemStatus = Schemas['SystemStatus']
export type UpcomingActivity = Schemas['UpcomingActivity']

export interface Page<T> {
  items: T[]
  page: number
  limit: number
  total: number
  totalPages: number
}

export interface Grant {
  permission: string
  condition?: unknown
  fields?: string[] | null
}

export * from './identity-spec'
