import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { z } from 'zod';

const mfaToken = z.string().min(1).max(512);
const noControlCharacters = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
const credentialId = z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/, 'must be base64url');
const blob = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+={0,2}$/, 'must be base64url');

export const passkeyNameSchema = z
  .string()
  .trim()
  .min(1, 'must not be empty')
  .max(60, 'must be at most 60 characters')
  .refine(noControlCharacters, 'must not contain control characters')
  .describe('A name the person recognizes, such as "Work laptop"');

/** What `navigator.credentials.create()` produced, as @simplewebauthn/browser sends it. The server checks every part. */
export const registrationResponseSchema = z
  .looseObject({
    id: credentialId,
    rawId: blob(1400),
    type: z.literal('public-key'),
    response: z.looseObject({
      clientDataJSON: blob(4096),
      attestationObject: blob(16_384),
      transports: z.array(z.string().max(20)).max(10).optional(),
    }),
    authenticatorAttachment: z.string().max(30).optional(),
    clientExtensionResults: z.looseObject({}).optional(),
  })
  .meta({ id: 'PasskeyRegistrationResponse' });

/** What `navigator.credentials.get()` produced. */
export const authenticationResponseSchema = z
  .looseObject({
    id: credentialId,
    rawId: blob(1400),
    type: z.literal('public-key'),
    response: z.looseObject({
      clientDataJSON: blob(4096),
      authenticatorData: blob(4096),
      signature: blob(2048),
      userHandle: z.string().max(128).optional(),
    }),
    authenticatorAttachment: z.string().max(30).optional(),
    clientExtensionResults: z.looseObject({}).optional(),
  })
  .meta({ id: 'PasskeyAuthenticationResponse' });

export const asRegistration = (value: z.infer<typeof registrationResponseSchema>) => value as unknown as RegistrationResponseJSON;
export const asAuthentication = (value: z.infer<typeof authenticationResponseSchema>) => value as unknown as AuthenticationResponseJSON;

export const passkeyViewSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    createdAt: z.iso.datetime(),
    lastUsedAt: z.iso.datetime().nullable(),
    deviceType: z.enum(['singleDevice', 'multiDevice']).describe('multiDevice: a passkey that syncs between devices'),
    backedUp: z.boolean(),
    transports: z.array(z.string()).describe('Hints such as internal, hybrid, usb'),
  })
  .meta({ id: 'Passkey' });

export const passkeyListSchema = z.object({ items: z.array(passkeyViewSchema) }).meta({ id: 'PasskeyList' });

const optionsObject = z.looseObject({ challenge: z.string() }).describe('Hand it to @simplewebauthn/browser as is');

export const passkeyRegisterOptionsResultSchema = z.object({ options: optionsObject }).meta({ id: 'PasskeyRegisterOptions' });

export const passkeyRegisterSchema = z
  .strictObject({ name: passkeyNameSchema.optional(), response: registrationResponseSchema })
  .meta({ id: 'PasskeyRegisterRequest' });

export const passkeyRenameSchema = z.strictObject({ name: passkeyNameSchema }).meta({ id: 'PasskeyRenameRequest' });

export const passkeyLoginOptionsResultSchema = z
  .object({ ticket: z.string().describe('Keep it on the server that talks to this API; send it back with the answer'), options: optionsObject })
  .meta({ id: 'PasskeyLoginOptions' });

export const passkeyLoginSchema = z
  .strictObject({
    ticket: z.string().min(20).max(128),
    response: authenticationResponseSchema,
    rememberDevice: z.boolean().default(false).describe('Skip the login check on this device next time (same rule as for a code)'),
  })
  .meta({ id: 'PasskeyLoginRequest' });

export const mfaPasskeyOptionsSchema = z.strictObject({ mfaToken }).meta({ id: 'MfaPasskeyOptionsRequest' });
export const mfaPasskeyOptionsResultSchema = z.object({ options: optionsObject }).meta({ id: 'MfaPasskeyOptions' });

export const mfaPasskeyVerifySchema = z
  .strictObject({
    mfaToken,
    response: authenticationResponseSchema,
    rememberDevice: z.boolean().default(false).describe('Skip the login check on this device next time (same rule as for a code)'),
  })
  .meta({ id: 'MfaPasskeyVerifyRequest' });

export const stepUpPasskeyVerifySchema = z.strictObject({ mfaToken, response: authenticationResponseSchema }).meta({ id: 'StepUpPasskeyVerifyRequest' });

