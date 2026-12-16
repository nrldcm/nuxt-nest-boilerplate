import * as z from 'zod'
import { ACTIVITY_CHANNELS, ACTIVITY_IMPACTS, ACTIVITY_STATUSES, ACTIVITY_TYPES } from '../types/schedule'
import type { ActivityPage, ActivityPreview, ScheduledActivity } from '../types/schedule'

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be a UUID').transform(v => v.toLowerCase())
const id = z.strictObject({ id: uuid })
const instant = z.iso.datetime({ offset: true })

export const ACTIVITY_TITLE_MIN = 3
export const ACTIVITY_TITLE_MAX = 200
export const ACTIVITY_MESSAGE_MAX = 500
export const ACTIVITY_REASON_MIN = 3
export const ACTIVITY_REASON_MAX = 500
export const ACTIVITY_MAX_REMINDERS = 6
export const ACTIVITY_MAX_REMINDER_MINUTES = 10_080
export const ACTIVITY_MAX_AFFECTED = 10

/** A time zone name such as Asia/Manila. The check is the runtime's own, so a made-up name never reaches the API. */
export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return true
  } catch {
    return false
  }
}

const timezone = z.string().max(64).refine(isTimeZone, 'is not a known time zone')
const roleName = z.string().trim().min(1).max(50)
const featureKey = z.string().trim().min(3).max(100)
const service = z.enum(['api', 'web'])
const rollout = z.enum(['rolling', 'all'])

const common = {
  title: z.string().trim().min(ACTIVITY_TITLE_MIN, `must be at least ${ACTIVITY_TITLE_MIN} characters`).max(ACTIVITY_TITLE_MAX),
  startsAt: instant,
  endsAt: instant.nullable().optional(),
  timezone: timezone.optional(),
  audience: z.union([z.literal('all'), z.array(roleName).min(1).max(20)]).default('all'),
  impact: z.enum(ACTIVITY_IMPACTS).optional(),
  affected: z.array(z.string().trim().min(1).max(80)).max(ACTIVITY_MAX_AFFECTED).default([]),
  message: z.string().trim().min(1).max(ACTIVITY_MESSAGE_MAX).nullable().optional(),
  channels: z.array(z.enum(ACTIVITY_CHANNELS)).max(2).default([]),
  reminders: z.array(z.number().int().min(1).max(ACTIVITY_MAX_REMINDER_MINUTES)).max(ACTIVITY_MAX_REMINDERS).default([1440, 60, 15])
}

/** What a new activity is made of; the same body is previewed and created. */
export const activityBodySchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('restart'), ...common, payload: z.strictObject({ service: service.default('api'), mode: rollout.default('rolling') }) }),
  z.strictObject({ type: z.literal('maintenance'), ...common, payload: z.strictObject({}).default({}) }),
  z.strictObject({ type: z.literal('feature_downtime'), ...common, payload: z.strictObject({ features: z.array(featureKey).min(1).max(20) }) }),
  z.strictObject({
    type: z.literal('config_change'),
    ...common,
    payload: z.strictObject({ service: service.default('api'), version: z.number().int().min(1).max(2_147_483_647), restart: z.enum(['rolling', 'all', 'none']).default('rolling') })
  }),
  z.strictObject({ type: z.literal('update'), ...common, payload: z.strictObject({}).default({}) }),
  z.strictObject({ type: z.literal('custom'), ...common, payload: z.strictObject({}).default({}) })
])

const reason = z.string().trim().min(ACTIVITY_REASON_MIN, `must be at least ${ACTIVITY_REASON_MIN} characters`).max(ACTIVITY_REASON_MAX)

export const activityOpSchemas = {
  'system.activities': z.strictObject({
    page: z.number().int().min(1).max(100_000).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    status: z.enum(ACTIVITY_STATUSES).optional(),
    type: z.enum(ACTIVITY_TYPES).optional(),
    from: instant.optional(),
    to: instant.optional(),
    order: z.enum(['asc', 'desc']).optional()
  }),
  'system.activity': id,
  'system.activityPreview': activityBodySchema,
  'system.activityCreate': activityBodySchema,
  'system.activityUpdate': z.strictObject({
    id: uuid,
    title: common.title.optional(),
    startsAt: instant.optional(),
    endsAt: instant.nullable().optional(),
    timezone: timezone.optional(),
    audience: z.union([z.literal('all'), z.array(roleName).min(1).max(20)]).optional(),
    impact: z.enum(ACTIVITY_IMPACTS).optional(),
    affected: common.affected.removeDefault().optional(),
    message: common.message,
    channels: common.channels.removeDefault().optional(),
    reminders: common.reminders.removeDefault().optional(),
    payload: z.strictObject({
      service: service.optional(),
      mode: rollout.optional(),
      features: z.array(featureKey).min(1).max(20).optional(),
      version: z.number().int().min(1).max(2_147_483_647).optional(),
      restart: z.enum(['rolling', 'all', 'none']).optional()
    }).optional()
  }).refine(body => Object.keys(body).some(key => key !== 'id'), { message: 'change at least one field', path: ['title'] }),
  'system.activityCancel': z.strictObject({ id: uuid, reason }),
  'system.activityApprove': id
} as const

export interface ActivityOpOutputs {
  'system.activities': ActivityPage
  'system.activity': ScheduledActivity
  'system.activityPreview': ActivityPreview
  'system.activityCreate': ScheduledActivity
  'system.activityUpdate': ScheduledActivity
  'system.activityCancel': ScheduledActivity
  'system.activityApprove': ScheduledActivity
}

/** Everything about planned activities needs one permission. Restarts and settings changes are checked again by the API. */
export const activityOpAccess: Record<keyof typeof activityOpSchemas, string> = {
  'system.activities': 'system:schedule',
  'system.activity': 'system:schedule',
  'system.activityPreview': 'system:schedule',
  'system.activityCreate': 'system:schedule',
  'system.activityUpdate': 'system:schedule',
  'system.activityCancel': 'system:schedule',
  'system.activityApprove': 'system:schedule'
}
