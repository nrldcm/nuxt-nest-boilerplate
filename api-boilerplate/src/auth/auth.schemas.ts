import { z } from 'zod';
import { USER_STATUSES } from '../access-control/attributes.js';
import { emailSchema, passwordSchema } from '../common/validation.js';
import { roleSummarySchema } from '../users/users.schemas.js';

const totpCode = z.string().regex(/^\d{6}$/, 'must be a 6-digit code');

export const loginSchema = z
  .strictObject({
    email: emailSchema,
    password: z.string().min(1).max(1024),
  })
  .meta({ id: 'LoginRequest' });
export type LoginInput = z.infer<typeof loginSchema>;

export const refreshSchema = z
  .strictObject({ refreshToken: z.string().min(1).max(512) })
  .meta({ id: 'RefreshRequest' });

export const changePasswordSchema = z
  .strictObject({ currentPassword: z.string().min(1).max(1024), newPassword: passwordSchema })
  .refine((v) => v.currentPassword !== v.newPassword, { message: 'must differ from the current password', path: ['newPassword'] })
  .meta({ id: 'ChangePasswordRequest' });

export const mfaCodeSchema = z.strictObject({ code: totpCode }).meta({ id: 'MfaCodeRequest' });

export const tokenPairSchema = z
  .object({
    tokenType: z.literal('Bearer'),
    accessToken: z.string(),
    expiresIn: z.number().int().describe('Seconds until the access token expires'),
    refreshToken: z.string().describe('Single use; rotate it with POST /auth/refresh'),
  })
  .meta({ id: 'TokenPair' });

export const effectiveGrantSchema = z
  .object({
    permission: z.string(),
    role: z.string(),
    condition: z.unknown().nullable(),
    fields: z.array(z.string()).nullable(),
  })
  .meta({ id: 'EffectiveGrant' });

export const meSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    emailVerified: z.boolean().describe('Whether the email address has been verified'),
    phone: z.string().nullable().describe('The phone number, masked for display; null when none is set'),
    firstName: z.string(),
    lastName: z.string(),
    department: z.string().nullable(),
    status: z.enum(USER_STATUSES),
    roles: z.array(roleSummarySchema),
    level: z.number().int(),
    isSuperAdmin: z.boolean(),
    mfaEnabled: z.boolean(),
    mfaVerified: z.boolean().describe('Whether this access token was issued after a second factor'),
    grants: z.array(effectiveGrantSchema),
  })
  .meta({ id: 'Me' });

export const mfaStatusSchema = z
  .object({ enabled: z.boolean(), recoveryCodesRemaining: z.number().int() })
  .meta({ id: 'MfaStatus' });

export const mfaEnrollmentSchema = z
  .object({
    secret: z.string().describe('Base32 secret for manual entry'),
    uri: z.string().describe('otpauth:// URI to render as a QR code'),
  })
  .meta({ id: 'MfaEnrollment' });

export const recoveryCodesSchema = z
  .object({ recoveryCodes: z.array(z.string()).describe('Shown once; store them safely') })
  .meta({ id: 'RecoveryCodes' });
