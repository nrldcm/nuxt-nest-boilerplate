import type { components } from '../api/schema'

type Schemas = components['schemas']

/** A planned activity: a restart, maintenance, a feature switched off for a while, or a notice. */
export type ScheduledActivity = Schemas['ScheduledActivity']
export type ActivityPage = Schemas['ActivityPage']
export type ActivityPreview = Schemas['ActivityPreview']
export type ActivityNotice = ActivityPreview['notices'][number]

export const ACTIVITY_TYPES = ['update', 'maintenance', 'feature_downtime', 'restart', 'config_change', 'custom'] as const
export type ActivityType = (typeof ACTIVITY_TYPES)[number]
export const ACTIVITY_STATUSES = ['scheduled', 'in_progress', 'completed', 'cancelled', 'failed'] as const
export type ActivityStatus = (typeof ACTIVITY_STATUSES)[number]
export const ACTIVITY_IMPACTS = ['none', 'slow', 'partial', 'unavailable'] as const
export type ActivityImpact = (typeof ACTIVITY_IMPACTS)[number]
export const ACTIVITY_CHANNELS = ['email', 'sms'] as const
export type ActivityChannel = (typeof ACTIVITY_CHANNELS)[number]
