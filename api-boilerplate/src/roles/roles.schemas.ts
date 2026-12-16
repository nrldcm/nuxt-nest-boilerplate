import { z } from 'zod';
import { conditionSchema } from '../access-control/condition.js';
import { PERMISSION_CODES } from '../access-control/permissions.js';
import { descriptionSchema, isoDate, slugSchema } from '../common/validation.js';

export const grantSchema = z
  .strictObject({
    permission: z
      .string()
      .refine((code) => PERMISSION_CODES.includes(code), 'unknown permission code')
      .describe('A permission code, `<resource>:*` or `*`'),
    condition: conditionSchema.nullable().optional().describe('ABAC condition; omit for an unconditional grant'),
    fields: z
      .array(z.string().max(64))
      .min(1)
      .max(20)
      .nullable()
      .optional()
      .describe('Field-level restriction for field-scoped actions (users:update); omit for every field'),
  })
  .meta({ id: 'Grant' });
export type GrantInput = z.infer<typeof grantSchema>;

const grantsSchema = z
  .array(grantSchema)
  .max(100)
  .refine((grants) => new Set(grants.map((g) => g.permission)).size === grants.length, 'a permission may appear once');

export const createRoleSchema = z
  .strictObject({
    name: slugSchema(64),
    description: descriptionSchema(255).nullable().optional(),
    level: z.number().int().min(1).max(999).describe('Higher levels manage lower ones; must be below your own'),
    grants: grantsSchema.default([]),
  })
  .meta({ id: 'CreateRoleRequest' });
export type CreateRoleInput = z.infer<typeof createRoleSchema>;

export const updateRoleSchema = z
  .strictObject({
    description: descriptionSchema(255).nullable(),
    level: z.number().int().min(1).max(999),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'nothing to update')
  .meta({ id: 'UpdateRoleRequest' });
export type UpdateRoleInput = z.infer<typeof updateRoleSchema>;

export const replaceGrantsSchema = z.strictObject({ grants: grantsSchema }).meta({ id: 'ReplaceGrantsRequest' });

export const grantResponseSchema = z
  .object({
    permission: z.string(),
    condition: z.unknown().nullable(),
    fields: z.array(z.string()).nullable(),
  })
  .meta({ id: 'GrantResponse' });

export const roleSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    level: z.number().int(),
    isSystem: z.boolean(),
    grants: z.array(grantResponseSchema),
    createdAt: isoDate,
    updatedAt: isoDate,
  })
  .meta({ id: 'Role' });
export type RoleResponse = z.infer<typeof roleSchema>;

export const roleListSchema = z.array(roleSchema).meta({ id: 'RoleList' });

export const permissionSchema = z
  .object({ code: z.string(), description: z.string() })
  .meta({ id: 'Permission' });

export const permissionListSchema = z.array(permissionSchema).meta({ id: 'PermissionList' });
