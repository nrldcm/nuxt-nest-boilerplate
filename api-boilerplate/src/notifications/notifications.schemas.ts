import { z } from 'zod';
import { uuidSchema } from '../common/http/pagination.js';
import { NOTIFICATION_CATEGORIES, NOTIFICATION_SEVERITIES } from './entities/user-notification.entity.js';

export const listNotificationsQuerySchema = z.strictObject({
  box: z.enum(['inbox', 'archived', 'all']).default('inbox'),
  unread: z.stringbool().optional(),
  category: z.enum(NOTIFICATION_CATEGORIES).optional(),
  severity: z.enum(NOTIFICATION_SEVERITIES).optional(),
  cursor: z.string().min(1).max(200).optional().describe('Opaque; the nextCursor of the previous page'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;

export const patchNotificationSchema = z
  .strictObject({ read: z.boolean().optional(), archived: z.boolean().optional() })
  .refine((v) => v.read !== undefined || v.archived !== undefined, 'send read and/or archived')
  .meta({ id: 'PatchNotificationRequest' });

export const readAllSchema = z.strictObject({ category: z.enum(NOTIFICATION_CATEGORIES).optional() }).meta({ id: 'ReadAllRequest' });

export const bulkSchema = z
  .strictObject({
    ids: z.array(uuidSchema).min(1).max(100),
    action: z.enum(['read', 'unread', 'archive', 'unarchive', 'delete']),
  })
  .meta({ id: 'BulkNotificationsRequest' });

const summary = z.object({
  id: z.string(),
  category: z.enum(NOTIFICATION_CATEGORIES),
  type: z.string(),
  severity: z.enum(NOTIFICATION_SEVERITIES),
  title: z.string(),
  body: z.string(),
  read: z.boolean(),
  readAt: z.iso.datetime().nullable(),
  archivedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});

export const notificationSummarySchema = summary.meta({ id: 'NotificationSummary' });
export const notificationPageSchema = z
  .object({ items: z.array(summary), nextCursor: z.string().nullable() })
  .meta({ id: 'NotificationPage' });
export const notificationDetailSchema = summary
  .extend({ details: z.record(z.string(), z.unknown()).nullable() })
  .meta({ id: 'NotificationDetail' });

const severityCounts = z.object({ critical: z.number().int(), warning: z.number().int(), info: z.number().int() });
export const notificationCountsSchema = z
  .object({
    inbox: z.object({
      total: z.number().int(),
      unread: z.number().int(),
      bySeverity: severityCounts,
      byCategory: z.object({ security: z.number().int(), account: z.number().int(), system: z.number().int(), app: z.number().int() }),
    }),
    archived: z.object({ total: z.number().int() }),
    all: z.object({ total: z.number().int(), unread: z.number().int() }),
  })
  .meta({ id: 'NotificationCounts' });

export const mutationResultSchema = z
  .object({ notification: summary.optional(), updated: z.number().int().optional(), counts: notificationCountsSchema })
  .meta({ id: 'NotificationMutationResult' });

export const bulkResultSchema = z
  .object({
    results: z.array(z.object({ id: z.string(), status: z.enum(['ok', 'not_found', 'conflict']) })),
    counts: notificationCountsSchema,
  })
  .meta({ id: 'BulkNotificationsResult' });
