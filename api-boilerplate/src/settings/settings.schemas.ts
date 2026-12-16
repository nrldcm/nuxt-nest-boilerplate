import { z } from 'zod';
import { isFeatureKey } from './features.js';

export const MFA_METHOD_TYPES = ['sms', 'email', 'totp', 'backup', 'approve', 'passkey', 'inapp'] as const;
/** Two contexts: signing in, and everything sensitive (transactions, cash-outs, account and password changes, and other important actions). */
export const MFA_CONTEXTS = ['login', 'sensitive'] as const;
/** Strongest first; email before SMS because every text message costs money; backup codes are the last resort. */
const DEFAULT_METHOD_ORDER = ['totp', 'passkey', 'approve', 'inapp', 'email', 'sms', 'backup'] as const;
export type MfaMethodType = (typeof MFA_METHOD_TYPES)[number];
export type MfaContext = (typeof MFA_CONTEXTS)[number];

const methods = z
  .array(z.enum(MFA_METHOD_TYPES))
  .min(1)
  .max(MFA_METHOD_TYPES.length)
  .refine((list) => new Set(list).size === list.length, 'must not repeat a method');

export const contextPolicySchema = z.strictObject({ required: z.boolean(), allowedMethods: methods });

export const mfaPolicySchema = z
  .strictObject({
    contexts: z.strictObject({ login: contextPolicySchema, sensitive: contextPolicySchema }),
    rememberDeviceDays: z.number().int().min(0).max(90),
  })
  .meta({ id: 'MfaPolicy' });

export const signupSettingsSchema = z
  .strictObject({ enabled: z.boolean(), requireApproval: z.boolean(), requireEmailVerification: z.boolean() })
  .meta({ id: 'SignupSettings' });

export const notificationSettingsSchema = z
  .strictObject({
    newDeviceAlerts: z.boolean(),
    allowUserOptOut: z.boolean(),
    onboardingSms: z.boolean(),
    inApp: z.boolean(),
    email: z.boolean(),
    sms: z.boolean(),
  })
  .meta({ id: 'NotificationSettings' });

export const featureEntrySchema = z.strictObject({
  enabled: z.boolean(),
  message: z.string().trim().max(300).optional(),
  until: z.iso.datetime().nullable().optional(),
});

export const featuresSchema = z
  .record(z.string(), featureEntrySchema)
  .superRefine((value, ctx) => {
    for (const key of Object.keys(value)) {
      if (!isFeatureKey(key)) ctx.addIssue({ code: 'custom', path: [key], message: 'unknown feature key' });
    }
  })
  .meta({ id: 'FeatureSwitches' });

export const maintenanceSchema = z
  .strictObject({
    enabled: z.boolean(),
    message: z.string().trim().min(1).max(500),
    startsAt: z.iso.datetime().nullable(),
    endsAt: z.iso.datetime().nullable(),
    allowRoles: z.array(z.string().trim().min(1).max(50)).max(20),
  })
  .refine((m) => !m.startsAt || !m.endsAt || m.startsAt < m.endsAt, { message: 'endsAt must be after startsAt', path: ['endsAt'] })
  .meta({ id: 'Maintenance' });

/** How long audit data is kept. 0 keeps it forever; anything else is between 3 months and 10 years. */
export const RETENTION_MIN_DAYS = 90;
export const RETENTION_MAX_DAYS = 3650;
export const retentionDaysSchema = z
  .number()
  .int()
  .refine((days) => days === 0 || (days >= RETENTION_MIN_DAYS && days <= RETENTION_MAX_DAYS), {
    message: `must be 0 (keep forever) or between ${RETENTION_MIN_DAYS} and ${RETENTION_MAX_DAYS} days`,
  });

export const retentionSettingsSchema = z
  .strictObject({
    auditTrailDays: retentionDaysSchema.describe('Days the audit trail is kept; 0 keeps it forever. Entries newer than 90 days are never deleted'),
    auditLogsDays: retentionDaysSchema.describe('Days audit logs and HTTP request logs are kept; 0 keeps them forever'),
  })
  .meta({ id: 'RetentionSettings' });

export type MfaPolicy = z.infer<typeof mfaPolicySchema>;
export type ContextPolicy = z.infer<typeof contextPolicySchema>;
export type SignupSettings = z.infer<typeof signupSettingsSchema>;
export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;
export type FeatureEntry = z.infer<typeof featureEntrySchema>;
export type FeatureSwitches = z.infer<typeof featuresSchema>;
export type MaintenanceSettings = z.infer<typeof maintenanceSchema>;
export type RetentionSettings = z.infer<typeof retentionSettingsSchema>;

export interface AppSettings {
  security: { mfa: MfaPolicy };
  signup: SignupSettings;
  notifications: NotificationSettings;
  features: FeatureSwitches;
  maintenance: MaintenanceSettings;
  retention: RetentionSettings;
}

export const DEFAULT_SETTINGS: AppSettings = {
  security: {
    mfa: {
      contexts: {
        login: { required: false, allowedMethods: [...DEFAULT_METHOD_ORDER] },
        sensitive: { required: true, allowedMethods: [...DEFAULT_METHOD_ORDER] },
      },
      rememberDeviceDays: 7,
    },
  },
  signup: { enabled: true, requireApproval: true, requireEmailVerification: true },
  notifications: { newDeviceAlerts: true, allowUserOptOut: true, onboardingSms: true, inApp: true, email: true, sms: true },
  features: {},
  maintenance: { enabled: false, message: "We're upgrading the system.", startsAt: null, endsAt: null, allowRoles: ['super_admin', 'developer'] },
  retention: { auditTrailDays: 365, auditLogsDays: 90 },
};

export const SETTING_KEYS = ['security.mfa', 'signup', 'notifications', 'features', 'maintenance', 'retention'] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

const partialContext = contextPolicySchema.partial();

export const updateSettingsSchema = z
  .strictObject({
    security: z
      .strictObject({
        mfa: z
          .strictObject({
            contexts: z.strictObject({ login: partialContext, sensitive: partialContext }).partial(),
            rememberDeviceDays: z.number().int().min(0).max(90),
          })
          .partial(),
      })
      .partial(),
    signup: signupSettingsSchema.partial(),
    notifications: notificationSettingsSchema.partial(),
    features: z.record(z.string(), featureEntrySchema),
    maintenance: z
      .strictObject({
        enabled: z.boolean(),
        message: z.string().trim().min(1).max(500),
        startsAt: z.iso.datetime().nullable(),
        endsAt: z.iso.datetime().nullable(),
        allowRoles: z.array(z.string().trim().min(1).max(50)).max(20),
      })
      .partial(),
  })
  .partial()
  .meta({ id: 'UpdateSettingsRequest' });

/** The retention section alone: it has its own route because changing it needs a step-up check. */
export const updateRetentionSchema = retentionSettingsSchema.partial().refine((v) => Object.keys(v).length > 0, 'nothing to update').meta({ id: 'UpdateRetentionRequest' });
export type UpdateRetentionInput = z.infer<typeof updateRetentionSchema>;
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;

export const settingsResponseSchema = z
  .object({
    security: z.object({ mfa: mfaPolicySchema }),
    signup: signupSettingsSchema,
    notifications: notificationSettingsSchema,
    features: featuresSchema,
    maintenance: maintenanceSchema,
    retention: retentionSettingsSchema,
  })
  .meta({ id: 'Settings' });
