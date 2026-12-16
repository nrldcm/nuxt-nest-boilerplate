import { z } from 'zod';
import { pageSchema, paginationQuerySchema, uuidSchema } from '../common/http/pagination.js';
import { departmentSchema, isoDate } from '../common/validation.js';

export const approveUserSchema = z
  .strictObject({
    roleIds: z
      .array(uuidSchema)
      .min(1)
      .max(20)
      .refine((ids) => new Set(ids).size === ids.length, 'must not contain duplicates'),
    department: departmentSchema.nullable().optional(),
  })
  .meta({ id: 'ApproveUserRequest' });
export type ApproveUserInput = z.infer<typeof approveUserSchema>;

export const rejectUserSchema = z
  .strictObject({ reason: z.string().trim().min(1).max(500).optional() })
  .meta({ id: 'RejectUserRequest' });
export type RejectUserInput = z.infer<typeof rejectUserSchema>;

export const recoveryStatusSchema = z.enum(['open', 'approved', 'rejected', 'expired']);

export const listRecoveryQuerySchema = paginationQuerySchema.extend({ status: recoveryStatusSchema.optional() });
export type ListRecoveryQuery = z.infer<typeof listRecoveryQuerySchema>;

export const recoveryRequestViewSchema = z
  .object({
    id: z.string(),
    userId: z.string(),
    email: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    status: recoveryStatusSchema,
    reason: z.string(),
    decidedById: z.string().nullable(),
    decidedAt: isoDate.nullable(),
    createdAt: isoDate,
    expiresAt: isoDate,
  })
  .meta({ id: 'RecoveryRequestView' });
export type RecoveryRequestView = z.infer<typeof recoveryRequestViewSchema>;
export const recoveryPageSchema = pageSchema(recoveryRequestViewSchema, 'RecoveryRequestPage');

export { uuidSchema };
