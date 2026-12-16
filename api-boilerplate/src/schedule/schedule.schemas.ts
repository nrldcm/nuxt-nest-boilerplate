import { z } from 'zod';
import { isTimeZone } from '../common/time-zone.js';
import { pageSchema } from '../common/http/pagination.js';
import { ACTIVITY_IMPACTS, ACTIVITY_STATUSES, ACTIVITY_TYPES, EXTRA_CHANNELS } from './entities/scheduled-activity.entity.js';

const instant = z.iso.datetime({ offset: true }).describe('ISO 8601 date and time with an offset or Z; stored and returned in UTC');
const roleName = z.string().trim().min(1).max(50);
const featureKey = z.string().trim().min(3).max(100);
const timezone = z.string().max(64).refine(isTimeZone, 'must be an IANA time zone such as Asia/Manila').describe('Time zone used to write times in notices (default Asia/Manila)');

const common = {
  title: z.string().trim().min(3).max(200).describe('Name shown to administrators; for a custom notice it is also the headline users see'),
  startsAt: instant,
  endsAt: instant.nullable().optional(),
  timezone: timezone.optional(),
  audience: z.union([z.literal('all'), z.array(roleName).min(1).max(20)]).default('all').describe('"all", or the role names whose members are told'),
  impact: z.enum(ACTIVITY_IMPACTS).optional().describe('Defaults by type'),
  affected: z.array(z.string().trim().min(1).max(80)).max(10).default([]).describe('Plain-language names of what is affected, such as "Facebook sign-in"'),
  message: z.string().trim().min(1).max(500).nullable().optional().describe('An optional note added to every notice'),
  channels: z.array(z.enum(EXTRA_CHANNELS)).max(2).default([]).describe('Email and SMS copies; in-app is always on'),
  reminders: z.array(z.number().int().min(1).max(10_080)).max(6).default([1440, 60, 15]).describe('Minutes before the start'),
};

const serviceTarget = z.enum(['api', 'web']);
const rolloutMode = z.enum(['rolling', 'all']);

export const createActivitySchema = z
  .discriminatedUnion('type', [
    z.strictObject({ type: z.literal('restart'), ...common, payload: z.strictObject({ service: serviceTarget.default('api'), mode: rolloutMode.default('rolling') }) }),
    z.strictObject({ type: z.literal('maintenance'), ...common, payload: z.strictObject({}).default({}) }),
    z.strictObject({ type: z.literal('feature_downtime'), ...common, payload: z.strictObject({ features: z.array(featureKey).min(1).max(20) }) }),
    z.strictObject({
      type: z.literal('config_change'),
      ...common,
      payload: z.strictObject({ service: serviceTarget.default('api'), version: z.number().int().min(1), restart: z.enum(['rolling', 'all', 'none']).default('rolling') }),
    }),
    z.strictObject({ type: z.literal('update'), ...common, payload: z.strictObject({}).default({}) }),
    z.strictObject({ type: z.literal('custom'), ...common, payload: z.strictObject({}).default({}) }),
  ])
  .meta({ id: 'CreateActivityRequest' });
export type CreateActivityInput = z.infer<typeof createActivitySchema>;

const patchPayload = z.strictObject({
  service: serviceTarget.optional(),
  mode: rolloutMode.optional(),
  features: z.array(featureKey).min(1).max(20).optional(),
  version: z.number().int().min(1).optional(),
  restart: z.enum(['rolling', 'all', 'none']).optional(),
});

export const updateActivitySchema = z
  .strictObject({
    title: common.title.optional(),
    startsAt: instant.optional(),
    endsAt: instant.nullable().optional(),
    timezone: timezone.optional(),
    audience: common.audience.removeDefault().optional(),
    impact: z.enum(ACTIVITY_IMPACTS).optional(),
    affected: common.affected.removeDefault().optional(),
    message: common.message,
    channels: common.channels.removeDefault().optional(),
    reminders: common.reminders.removeDefault().optional(),
    payload: patchPayload.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'send at least one field to change')
  .meta({ id: 'UpdateActivityRequest' });
export type UpdateActivityInput = z.infer<typeof updateActivitySchema>;

export const cancelActivitySchema = z.strictObject({ reason: z.string().trim().min(3).max(500) }).meta({ id: 'CancelActivityRequest' });

export const listActivitiesQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(ACTIVITY_STATUSES).optional(),
  type: z.enum(ACTIVITY_TYPES).optional(),
  from: instant.optional().describe('Only activities starting at or after this time'),
  to: instant.optional().describe('Only activities starting before this time'),
  order: z.enum(['asc', 'desc']).default('desc'),
});
export type ListActivitiesQuery = z.infer<typeof listActivitiesQuerySchema>;

const person = z.object({ id: z.string(), name: z.string() }).nullable();

export const activitySchema = z
  .object({
    id: z.string(),
    type: z.enum(ACTIVITY_TYPES),
    title: z.string(),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime().nullable(),
    timezone: z.string(),
    payload: z.object({ service: serviceTarget, mode: rolloutMode, features: z.array(z.string()), version: z.number().int(), restart: z.enum(['rolling', 'all', 'none']) }).partial(),
    audience: z.union([z.literal('all'), z.array(z.string())]),
    impact: z.enum(ACTIVITY_IMPACTS),
    affected: z.array(z.string()),
    message: z.string().nullable(),
    channels: z.array(z.enum(EXTRA_CHANNELS)),
    reminders: z.array(z.number().int()),
    status: z.enum(ACTIVITY_STATUSES),
    requiresApproval: z.boolean(),
    approvedBy: person,
    createdBy: person,
    cancelledReason: z.string().nullable(),
    revision: z.number().int(),
    executedAt: z.iso.datetime().nullable(),
    startedAt: z.iso.datetime().nullable(),
    endedAt: z.iso.datetime().nullable(),
    result: z.object({ outcome: z.string(), reason: z.string() }).partial().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'ScheduledActivity' });
export type ActivityDto = z.infer<typeof activitySchema>;

export const activityPageSchema = pageSchema(activitySchema, 'ActivityPage');

const channelPreviewSchema = z.object({
  inApp: z.object({ title: z.string(), body: z.string(), severity: z.enum(['info', 'warning']) }),
  email: z.object({ subject: z.string(), text: z.string() }).nullable(),
  sms: z.string().nullable(),
});

export const upcomingItemSchema = z
  .object({
    id: z.string(),
    kind: z.enum(['update', 'maintenance', 'feature', 'notice']).describe('What the activity is, in plain terms; internal activity types are never exposed'),
    title: z.string().describe('Short plain headline, for example "Planned update"'),
    message: z.string().describe('Plain explanation of what users will notice'),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime().nullable(),
    timezone: z.string(),
    impact: z.enum(ACTIVITY_IMPACTS),
    status: z.enum(['scheduled', 'in_progress']),
  })
  .meta({ id: 'UpcomingActivity' });
export type UpcomingItem = z.infer<typeof upcomingItemSchema>;

export const activityPreviewSchema = z
  .object({
    banner: z.object({ title: z.string(), message: z.string() }),
    notices: z.array(
      z.object({
        kind: z.enum(['scheduled', 'reminder', 'start', 'end', 'moved', 'cancelled']),
        when: z.iso.datetime().nullable().describe('When the notice is sent; null when it is sent as soon as the event happens'),
        channels: channelPreviewSchema,
      }),
    ),
  })
  .meta({ id: 'ActivityPreview' });
