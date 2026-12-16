import { z } from 'zod';
import { emailSchema } from '../common/validation.js';
import { MFA_CONTEXTS, MFA_METHOD_TYPES } from '../settings/settings.schemas.js';

const method = z.enum(MFA_METHOD_TYPES);
const mfaToken = z.string().min(1).max(512);

export const mfaChallengeSchema = z
  .strictObject({ mfaToken, method: z.enum(['sms', 'email']).describe('Where to send the code') })
  .meta({ id: 'MfaChallengeRequest' });

export const mfaVerifySchema = z
  .strictObject({
    mfaToken,
    method,
    code: z.string().trim().min(4).max(64).describe('6-digit code, or a backup code for method=backup'),
    rememberDevice: z.boolean().default(false).describe('Skip the login check on this device (needs X-Device-Id and an org policy that allows it)'),
  })
  .meta({ id: 'MfaVerifyRequest' });

export const stepUpStartSchema = z
  .strictObject({
    context: z.enum(['sensitive']).default('sensitive'),
    action: z.string().max(64).optional().describe('What the check is for: a key such as `sessions.revoke`. An unknown value is shown as a sensitive change.'),
  })
  .meta({ id: 'StepUpStartRequest' });

export const stepUpVerifySchema = z
  .strictObject({ mfaToken, method, code: z.string().trim().min(4).max(64) })
  .meta({ id: 'StepUpVerifyRequest' });

const methodList = z.array(method).max(MFA_METHOD_TYPES.length);
const channelChoice = z.strictObject({ inApp: z.boolean().optional(), email: z.boolean().optional(), sms: z.boolean().optional() });

export const securitySettingsUpdateSchema = z
  .strictObject({
    preferences: z
      .strictObject(Object.fromEntries(MFA_CONTEXTS.map((c) => [c, methodList.optional()])) as Record<(typeof MFA_CONTEXTS)[number], z.ZodOptional<typeof methodList>>)
      .optional()
      .describe('Method order per context; the first is offered first'),
    newDeviceAlerts: z.boolean().optional(),
    notificationPreferences: z
      .strictObject({ security: channelChoice.optional(), account: channelChoice.optional(), system: channelChoice.optional(), app: channelChoice.optional() })
      .optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'nothing to update')
  .meta({ id: 'SecuritySettingsUpdate' });

export const phoneStartSchema = z
  .strictObject({ phone: z.string().trim().min(8).max(24) })
  .meta({ id: 'PhoneStartRequest' });

export const phoneVerifySchema = z.strictObject({ code: z.string().trim().min(4).max(10) }).meta({ id: 'PhoneVerifyRequest' });

export const emailChangeStartSchema = z
  .strictObject({ email: emailSchema.describe('The new address; a code is sent to it') })
  .meta({ id: 'EmailChangeStartRequest' });

export const emailChangeVerifySchema = z
  .strictObject({ email: emailSchema.describe('The same new address the code was sent to'), code: z.string().trim().min(4).max(10) })
  .meta({ id: 'EmailChangeVerifyRequest' });

export const emailVerifySchema =z.strictObject({ token: z.string().trim().min(20).max(128) }).meta({ id: 'EmailVerifyRequest' });

export const renameDeviceSchema = z
  .strictObject({
    name: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .regex(/^[^\p{Cc}]+$/u, 'must not contain control characters')
      .nullable()
      .describe('The name to show for this device, 1 to 60 characters; null goes back to the detected name'),
  })
  .meta({ id: 'RenameDeviceRequest' });

const methodFlags = z.object({ sms: z.boolean(), email: z.boolean(), totp: z.boolean(), backup: z.boolean(), approve: z.boolean(), passkey: z.boolean(), inapp: z.boolean() });
const perContext = <T extends z.ZodType>(value: T) => z.object({ login: value, sensitive: value });
const channelFlags = z.object({ inApp: z.boolean(), email: z.boolean(), sms: z.boolean() });

const methodOption = z.object({
  type: method,
  target: z.string().optional().describe('Masked destination, for sms and email'),
  inApp: z.boolean().optional().describe('Only on totp: the code shown inside the app works in this entry too. With both authenticators there is one entry, totp'),
});

export const mfaMethodsSchema = z.array(methodOption).describe('In the order to offer them: the first is the default');

export const mfaChallengeResultSchema = z
  .object({
    method: z.enum(['sms', 'email']),
    target: z.string().describe('Masked destination of the code'),
    resendAfterSeconds: z.number().int(),
    expiresInSeconds: z.number().int(),
  })
  .meta({ id: 'MfaChallengeResult' });

export const stepUpStartResultSchema = z
  .union([
    z.object({ stepUpToken: z.null() }).describe('The policy asks for nothing in this context'),
    z.object({ mfaToken: z.string(), methods: mfaMethodsSchema }).describe('Verify with POST /auth/step-up/verify'),
  ])
  .meta({ id: 'StepUpStartResult' });

export const stepUpVerifyResultSchema = z
  .object({ stepUpToken: z.string().describe('Send it in X-Step-Up'), expiresInSeconds: z.number().int() })
  .meta({ id: 'StepUpVerifyResult' });

export const deviceSchema = z
  .object({
    id: z.string(),
    label: z.string().describe('Detected from the user agent, e.g. "Chrome on Windows"'),
    name: z.string().nullable().describe('The name the user gave it'),
    browser: z.string().nullable(),
    os: z.string().nullable(),
    deviceType: z.enum(['desktop', 'mobile', 'tablet', 'other']),
    location: z.object({ country: z.string().nullable(), countryName: z.string().nullable(), region: z.string().nullable(), city: z.string().nullable(), label: z.string() }).nullable().describe('Approximate, from the last session'),
    lastIp: z.string().nullable(),
    firstSeenAt: z.iso.datetime(),
    lastSeenAt: z.iso.datetime(),
    trusted: z.boolean(),
    trustedUntil: z.iso.datetime().nullable(),
    blocked: z.boolean().describe('Sign-ins from this device are refused'),
    blockedAt: z.iso.datetime().nullable(),
    current: z.boolean().describe('The device that sent this request (X-Device-Id)'),
  })
  .meta({ id: 'Device' });

export const deviceListSchema = z.array(deviceSchema).meta({ id: 'DeviceList' });

export const inappAuthenticatorUpdateSchema = z.strictObject({ enabled: z.boolean() }).meta({ id: 'InAppAuthenticatorUpdateRequest' });

export const inappAuthenticatorStateSchema = z.object({ enabled: z.boolean() }).meta({ id: 'InAppAuthenticatorState' });

export const inappAuthenticatorCodeSchema = z
  .object({
    code: z.string().describe('6 digits. Good wherever the person is asked to verify: a sign-in on another device, or a sensitive action of another session or of an app signed in through single sign-on. Never for this session'),
    expiresInSeconds: z.number().int().describe('Until the code changes'),
    periodSeconds: z.number().int().describe('How long one code lasts'),
  })
  .meta({ id: 'InAppAuthenticatorCode' });

export const securitySettingsSchema = z
  .object({
    preferences: perContext(z.array(method)).describe('The effective method order per context'),
    ownOrder: perContext(z.boolean()).describe('Whether the person saved their own order; false follows the organization'),
    newDeviceAlerts: z.boolean(),
    inappAuthenticator: z.object({ enabled: z.boolean(), available: z.boolean().describe('The organization and the feature switch allow it') }),
    notificationPreferences: z.object({ security: channelFlags, account: channelFlags, system: channelFlags, app: channelFlags }),
    enrolled: methodFlags.describe('Methods the user set up and can be asked for'),
    available: methodFlags.describe('Methods the user could opt into (email counts once verified)'),
    allowed: perContext(z.array(method)).describe('Methods the organization allows per context'),
    rememberDeviceDays: z.number().int(),
    organization: z.object({
      allowUserOptOut: z.boolean(),
      newDeviceAlerts: z.boolean(),
      inApp: z.boolean(),
      email: z.boolean(),
      sms: z.boolean(),
    }),
  })
  .meta({ id: 'SecuritySettings' });

export const phoneStartResultSchema = z
  .object({
    target: z.string().describe('Masked number the code was sent to'),
    resendAfterSeconds: z.number().int(),
    expiresInSeconds: z.number().int(),
  })
  .meta({ id: 'PhoneStartResult' });

export const emailChangeStartResultSchema = z
  .object({
    target: z.string().describe('Masked address the code was sent to'),
    resendAfterSeconds: z.number().int(),
    expiresInSeconds: z.number().int(),
  })
  .meta({ id: 'EmailChangeStartResult' });

export const emailChangeVerifyResultSchema = z.object({ email: z.string().describe('The new, verified address') }).meta({ id: 'EmailChangeVerifyResult' });

export const phoneVerifyResultSchema =z.object({ phone: z.string().describe('Masked, verified number') }).meta({ id: 'PhoneVerifyResult' });
