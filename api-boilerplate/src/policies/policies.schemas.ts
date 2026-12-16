import { z } from 'zod';
import { ATTRIBUTE_INPUTS, POLICY_EFFECTS } from '../access-control/attributes.js';
import { conditionSchema, OPERATORS } from '../access-control/condition.js';
import { ACTIONS, PERMISSION_CODES } from '../access-control/permissions.js';
import { pageSchema, paginationQuerySchema, uuidSchema } from '../common/http/pagination.js';
import { descriptionSchema, isoDate, slugSchema } from '../common/validation.js';

const actionsSchema = z
  .array(z.string().refine((code) => PERMISSION_CODES.includes(code), 'unknown action'))
  .min(1)
  .max(50)
  .refine((list) => new Set(list).size === list.length, 'must not contain duplicates')
  .describe('Actions the policy applies to: codes, `<resource>:*` or `*`');

const fieldsSchema = z.array(z.string().max(64)).min(1).max(20).nullable();

export const createPolicySchema = z
  .strictObject({
    name: slugSchema(100),
    description: descriptionSchema(500).nullable().optional(),
    effect: z.enum(POLICY_EFFECTS),
    actions: actionsSchema,
    condition: conditionSchema.nullable().optional(),
    fields: fieldsSchema.optional().describe('Allow policies only: field-level restriction'),
    enabled: z.boolean().default(true),
  })
  .meta({ id: 'CreatePolicyRequest' });
export type CreatePolicyInput = z.infer<typeof createPolicySchema>;

export const updatePolicySchema = z
  .strictObject({
    description: descriptionSchema(500).nullable(),
    effect: z.enum(POLICY_EFFECTS),
    actions: actionsSchema,
    condition: conditionSchema.nullable(),
    fields: fieldsSchema,
    enabled: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'nothing to update')
  .meta({ id: 'UpdatePolicyRequest' });
export type UpdatePolicyInput = z.infer<typeof updatePolicySchema>;

export const listPoliciesQuerySchema = paginationQuerySchema.extend({
  effect: z.enum(POLICY_EFFECTS).optional(),
  enabled: z.stringbool().optional(),
});
export type ListPoliciesQuery = z.infer<typeof listPoliciesQuerySchema>;

export const simulateSchema = z
  .strictObject({
    userId: uuidSchema.describe('The user to evaluate as'),
    action: z.enum(ACTIONS as [string, ...string[]]),
    resourceId: uuidSchema.optional().describe('A users, roles or policies record, for a record-level decision'),
    resource: z
      .record(z.string().max(64), z.union([z.string().max(256), z.number(), z.boolean(), z.null()]))
      .optional()
      .describe('Resource attributes to evaluate instead of a stored record'),
    environment: z
      .strictObject({
        ip: z.union([z.ipv4(), z.ipv6()]).optional(),
        hour: z.number().int().min(0).max(23).optional(),
        dayOfWeek: z.number().int().min(0).max(6).optional(),
        localHour: z.number().int().min(0).max(23).optional(),
        localDay: z.number().int().min(0).max(6).optional(),
      })
      .optional()
      .describe('Conditions to evaluate instead of the current ones. hour and dayOfWeek are UTC; localHour and localDay use the time zone of the organization. Giving one clock also sets the other.'),
  })
  .refine((v) => !(v.resourceId && v.resource), 'give resourceId or resource, not both')
  .meta({ id: 'SimulateRequest' });
export type SimulateInput = z.infer<typeof simulateSchema>;

export const policySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    effect: z.enum(POLICY_EFFECTS),
    actions: z.array(z.string()),
    condition: z.unknown().nullable(),
    fields: z.array(z.string()).nullable(),
    enabled: z.boolean(),
    isSystem: z.boolean(),
    createdAt: isoDate,
    updatedAt: isoDate,
  })
  .meta({ id: 'Policy' });
export type PolicyResponse = z.infer<typeof policySchema>;

export const policyPageSchema = pageSchema(policySchema, 'PolicyPage');

export const decisionSchema = z
  .object({
    allowed: z.boolean(),
    reason: z.enum(['granted', 'conditional', 'denied-by-policy', 'no-matching-grant']),
    conditional: z.boolean().describe('Route-level only: depends on the record'),
    grantedBy: z.array(z.string()),
    deniedBy: z.array(z.string()),
    fields: z.array(z.string()).nullable(),
    evaluated: z.object({
      subject: z.record(z.string(), z.unknown()),
      environment: z.record(z.string(), z.unknown()),
      resource: z.record(z.string(), z.unknown()).nullable(),
    }),
  })
  .meta({ id: 'AccessDecision' });

const attributeSchema = z.object({
  name: z.string(),
  type: z.string(),
  enum: z.array(z.string()).optional(),
  description: z.string(),
  label: z.string().optional().describe('Short name for people who are not developers'),
  input: z.enum(ATTRIBUTE_INPUTS).optional().describe('How to ask for the value when the type does not say it'),
  advanced: z.boolean().optional().describe('Valid in conditions, but a rule builder should not offer it'),
});

export const attributeCatalogSchema = z
  .object({
    operators: z.array(z.enum(OPERATORS)),
    subject: z.array(attributeSchema),
    environment: z.array(attributeSchema),
    resources: z.record(z.string(), z.array(attributeSchema)),
    resourceLabels: z.record(z.string(), z.string()).describe('Names for resources whose code does not say enough'),
    fieldScopedActions: z.record(z.string(), z.array(z.string())).describe('Actions that can be limited to fields, with their fields'),
    timeZone: z.string().describe('Time zone of env.localHour and env.localDay'),
  })
  .meta({ id: 'AttributeCatalog' });
