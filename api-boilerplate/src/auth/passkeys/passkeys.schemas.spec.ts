import { SoftwareAuthenticator } from '../../../test/api/software-authenticator.js';
import { authenticationResponseSchema, mfaPasskeyVerifySchema, passkeyLoginSchema, passkeyNameSchema, passkeyRegisterSchema, registrationResponseSchema } from './passkeys.schemas.js';

const authenticator = new SoftwareAuthenticator();
const creation = authenticator.create({ challenge: 'AAAA', rp: { id: 'localhost' }, user: { id: 'BBBB' } });
const assertion = authenticator.get({ challenge: 'AAAA' });

describe('passkey names', () => {
  it('are trimmed, not empty and at most 60 characters, without control characters', () => {
    expect(passkeyNameSchema.parse('  Work laptop ')).toBe('Work laptop');
    expect(passkeyNameSchema.safeParse('   ').success).toBe(false);
    expect(passkeyNameSchema.safeParse('x'.repeat(61)).success).toBe(false);
    expect(passkeyNameSchema.safeParse('x'.repeat(60)).success).toBe(true);
    expect(passkeyNameSchema.safeParse('a\nb').success).toBe(false);
    expect(passkeyNameSchema.safeParse('a\u0000b').success).toBe(false);
  });
});

describe('what the browser sends', () => {
  it('accepts what a real authenticator produced', () => {
    expect(registrationResponseSchema.safeParse(creation).success).toBe(true);
    expect(authenticationResponseSchema.safeParse(assertion).success).toBe(true);
  });

  it('refuses anything that is not a public-key credential in base64url, and anything too long', () => {
    expect(registrationResponseSchema.safeParse({ ...creation, type: 'password' }).success).toBe(false);
    expect(registrationResponseSchema.safeParse({ ...creation, id: 'not base64url!' }).success).toBe(false);
    expect(registrationResponseSchema.safeParse({ ...creation, id: 'a'.repeat(513) }).success).toBe(false);
    expect(registrationResponseSchema.safeParse({ ...creation, response: { ...creation.response, attestationObject: 'a'.repeat(20_000) } }).success).toBe(false);
    expect(authenticationResponseSchema.safeParse({ ...assertion, response: { ...assertion.response, signature: '' } }).success).toBe(false);
    expect(authenticationResponseSchema.safeParse({ ...assertion, response: { ...assertion.response, clientDataJSON: '{"type":"x"}' } }).success).toBe(false);
    expect(authenticationResponseSchema.safeParse({ ...assertion, response: undefined }).success).toBe(false);
  });

  it('keeps unknown keys, so a newer browser still works', () => {
    expect(registrationResponseSchema.parse({ ...creation, extra: 1 })).toMatchObject({ extra: 1 });
  });

  it('is strict about the request around it', () => {
    expect(passkeyRegisterSchema.safeParse({ response: creation }).success).toBe(true);
    expect(passkeyRegisterSchema.safeParse({ response: creation, name: 'Phone', userId: 'x' }).success).toBe(false);
    expect(passkeyLoginSchema.parse({ ticket: 't'.repeat(43), response: assertion }).rememberDevice).toBe(false);
    expect(passkeyLoginSchema.safeParse({ ticket: 'short', response: assertion }).success).toBe(false);
    expect(mfaPasskeyVerifySchema.safeParse({ mfaToken: '', response: assertion }).success).toBe(false);
  });
});
