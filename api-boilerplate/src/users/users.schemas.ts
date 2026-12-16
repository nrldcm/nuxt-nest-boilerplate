import { z } from 'zod';
import { USER_STATUSES } from '../access-control/attributes.js';
import { pageSchema, paginationQuerySchema, uuidSchema } from '../common/http/pagination.js';
import {
  departmentSchema,
  emailSchema,
  isoDate,
  passwordSchema,
  personNameSchema,
} from '../common/validation.js';

const roleIdsSchema = z
  .array(uuidSchema)
  .max(20)
  .refine((ids) => new Set(ids).size === ids.length, 'must not contain duplicates');

export const createUserSchema = z
  .strictObject({
    email: emailSchema,
    password: passwordSchema,
    firstName: personNameSchema,
    lastName: personNameSchema,
    department: departmentSchema.nullable().optional(),
    status: z.enum(['active', 'pending']).default('active'),
    roleIds: roleIdsSchema.optional().describe('Defaults to the "user" role'),
  })
  .meta({ id: 'CreateUserRequest' });
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .strictObject({
    email: emailSchema,
    firstName: personNameSchema,
    lastName: personNameSchema,
    department: departmentSchema.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'nothing to update')
  .meta({ id: 'UpdateUserRequest' });
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const updateUserStatusSchema = z
  .strictObject({ status: z.enum(USER_STATUSES) })
  .meta({ id: 'UpdateUserStatusRequest' });

export const assignRolesSchema = z.strictObject({ roleIds: roleIdsSchema }).meta({ id: 'AssignRolesRequest' });

export const resetPasswordSchema = z
  .strictObject({ newPassword: passwordSchema })
  .meta({ id: 'ResetPasswordRequest' });

export const listUsersQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().min(1).max(100).optional().describe('Matches email, first or last name'),
  status: z.enum(USER_STATUSES).optional(),
  department: departmentSchema.optional(),
  sort: z.enum(['createdAt', 'email', 'lastName']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
});
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;

export const roleSummarySchema = z
  .object({ id: z.string(), name: z.string(), level: z.number().int() })
  .meta({ id: 'RoleSummary' });

export const assignableRoleSchema = z
  .object({ id: z.string(), name: z.string(), description: z.string().nullable(), level: z.number().int() })
  .meta({ id: 'AssignableRole' });
export const assignableRolesSchema = z.array(assignableRoleSchema);
export type AssignableRole = z.infer<typeof assignableRoleSchema>;

export const userSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    department: z.string().nullable(),
    status: z.enum(USER_STATUSES),
    roles: z.array(roleSummarySchema),
    locked: z.boolean(),
    lastLoginAt: isoDate.nullable(),
    createdById: z.string().nullable(),
    createdAt: isoDate,
    updatedAt: isoDate,
  })
  .meta({ id: 'User' });
export type UserResponse = z.infer<typeof userSchema>;

export const userPageSchema = pageSchema(userSchema, 'UserPage');
