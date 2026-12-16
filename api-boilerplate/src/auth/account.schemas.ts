import { z } from 'zod';
import { emailSchema, passwordSchema, personNameSchema } from '../common/validation.js';

export const phoneSchema = z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'must be an E.164 number such as +639171234567');

export const signupSchema = z
  .strictObject({
    email: emailSchema,
    password: passwordSchema,
    firstName: personNameSchema,
    lastName: personNameSchema,
    phone: phoneSchema.optional(),
  })
  .meta({ id: 'SignupRequest' });
export type SignupInput = z.infer<typeof signupSchema>;

export const acceptedSchema = z.object({ message: z.string() }).meta({ id: 'Accepted' });

export const forgotPasswordSchema = z.strictObject({ email: emailSchema }).meta({ id: 'ForgotPasswordRequest' });

const tokenSchema = z.string().trim().min(20).max(128);

export const resetPasswordWithTokenSchema = z
  .strictObject({ token: tokenSchema, newPassword: passwordSchema })
  .meta({ id: 'PasswordResetRequest' });

export const recoveryRequestSchema = z
  .strictObject({
    mfaToken: z.string().min(1).max(512),
    reason: z.string().trim().min(10).max(1000),
  })
  .meta({ id: 'RecoveryRequest' });
