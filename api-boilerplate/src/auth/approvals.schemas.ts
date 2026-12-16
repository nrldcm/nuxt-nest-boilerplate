import { z } from 'zod';
import { tokenPairSchema } from './auth.schemas.js';
import { APPROVAL_STATUSES } from './entities/login-approval.entity.js';

const mfaToken = z.string().min(1).max(512);

export const approveStartSchema = z.strictObject({ mfaToken }).meta({ id: 'ApproveStartRequest' });

export const approveStatusSchema = z
  .strictObject({
    mfaToken,
    rememberDevice: z.boolean().default(false).describe('Skip the login check on this device next time (same rule as for a code)'),
  })
  .meta({ id: 'ApproveStatusRequest' });

export const stepUpApproveSchema = z.strictObject({ mfaToken }).meta({ id: 'StepUpApproveRequest' });

export const stepUpApproveStartSchema = z
  .strictObject({
    mfaToken,
    action: z.string().max(64).optional().describe('What the check is for (the same key as in `POST /auth/step-up/start`). An unknown value is shown as a sensitive change.'),
    summary: z
      .string()
      .max(300)
      .optional()
      .describe('Only for an app signed in through single sign-on: one plain sentence about what the person confirms, such as "Send ₱1,500.00 to Maria Santos". The dashboard shows it as "<app name> asks you to confirm: ..." next to the name the app was registered with. Cleaned to one line, links removed, cut at 120 characters. Ignored for anyone else.'),
  })
  .meta({ id: 'StepUpApproveStartRequest' });

export const approvalDecisionSchema = z
  .strictObject({ number: z.number().int().min(10).max(99).describe('The number the new device shows, picked from the choices') })
  .meta({ id: 'ApprovalApproveRequest' });

export const approveStartResultSchema = z
  .object({
    number: z.number().int().describe('Shown on the signing-in screen only'),
    expiresInSeconds: z.number().int(),
    pollAfterSeconds: z.number().int(),
  })
  .meta({ id: 'ApproveStartResult' });

const statusFields = {
  status: z.enum(APPROVAL_STATUSES),
  number: z.number().int().optional().describe('While pending: the number to show again'),
  expiresInSeconds: z.number().int().optional(),
  pollAfterSeconds: z.number().int().optional(),
};

export const approveStatusResultSchema = z
  .object({ ...statusFields, tokens: tokenPairSchema.optional().describe('Only when approved: the sign-in is finished') })
  .meta({ id: 'ApproveStatusResult' });

export const stepUpApproveStatusResultSchema = z
  .object({ ...statusFields, stepUpToken: z.string().optional(), stepUpExpiresInSeconds: z.number().int().optional() })
  .meta({ id: 'StepUpApproveStatusResult' });

export const pendingApprovalSchema = z.object({
  id: z.string(),
  kind: z.enum(['login', 'step_up']),
  action: z.string().nullable().describe('For a step-up: a key such as `sessions.revoke`, or null when it is not a known one'),
  actionLabel: z.string().nullable().describe('What the other device wants to do, in plain words (a sign-in has none)'),
  summary: z.string().nullable().describe('For a step-up from a single sign-on app: the sentence the app gave about what is confirmed, shown only together with `app`. Otherwise null'),
  app: z.object({ name: z.string() }).nullable().describe('The single sign-on app that asks, by the name it was registered with. Null when the request comes from a dashboard session'),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  device: z.object({ browser: z.string(), os: z.string(), type: z.string(), label: z.string() }),
  ip: z.string().nullable(),
  location: z.object({ label: z.string() }).nullable(),
  choices: z.array(z.number().int()).length(3).describe('The real number and two others, in a fixed order'),
  code: z.string().describe('The 6-digit code to type on the signing-in screen'),
});

export const pendingApprovalsSchema = z
  .object({ items: z.array(pendingApprovalSchema), serverTime: z.iso.datetime() })
  .meta({ id: 'PendingApprovals' });

export const approvalDecisionResultSchema = z
  .object({ status: z.enum(['approved', 'denied', 'blocked']) })
  .meta({ id: 'ApprovalDecisionResult' });
