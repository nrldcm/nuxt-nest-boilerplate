import type { MfaService } from '@nestjs/authentication';
import type { DataSource } from 'typeorm';
import type { SettingsService } from '../settings/settings.service.js';
import { DEFAULT_SETTINGS, type MfaMethodType } from '../settings/settings.schemas.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { PasswordResetTokenEntity } from './entities/account-tokens.entities.js';
import { UserSecuritySettingsEntity } from './entities/user-security.entities.js';
import type { ApprovalsService } from './approvals.service.js';
import type { InAppAuthenticatorService } from './inapp-authenticator.service.js';
import { MfaMethodsService, offeredMethods } from './mfa-methods.service.js';
import type { PasskeysService } from './passkeys/passkeys.service.js';

interface Scenario {
  user?: Partial<UserEntity>;
  preferences?: Record<string, MfaMethodType[]> | null;
  totp?: boolean;
  backupCodes?: number;
  disabled?: string[];
  allowed?: Partial<Record<'login' | 'sensitive', MfaMethodType[]>>;
  required?: boolean;
  approveAvailable?: boolean;
  passkeys?: number;
  /** The person switched the in-app authenticator on. */
  inapp?: boolean;
  /** Another session could show a code right now. */
  inappAvailable?: boolean;
  /** The password was reset through an email link a moment ago. */
  passwordReset?: boolean;
}

function setup(s: Scenario = {}) {
  const user = { id: 'u1', email: 'ana@example.com', phone: null, phoneVerifiedAt: null, emailVerifiedAt: null, ...s.user };
  const repositories = new Map<unknown, unknown>([
    [UserEntity, { findOneBy: async () => user }],
    [PasswordResetTokenEntity, { existsBy: async () => s.passwordReset ?? false }],
    [UserSecuritySettingsEntity, { findOneBy: async () => (s.preferences === undefined && !s.inapp ? null : { mfaPreferences: s.preferences ?? null, inappAuthenticator: s.inapp ?? false }) }],
  ]);
  const policy = structuredClone(DEFAULT_SETTINGS.security.mfa);
  for (const [context, methods] of Object.entries(s.allowed ?? {})) policy.contexts[context as 'login'].allowedMethods = methods!;
  if (s.required !== undefined) policy.contexts.login.required = s.required;
  const settings = {
    mfaPolicy: async () => policy,
    featureState: async (key: string) => ({ enabled: !(s.disabled ?? []).includes(key) }),
  };
  const mfa = { isEnrolled: async () => s.totp ?? false, remainingRecoveryCodes: async () => s.backupCodes ?? 0 };
  const dataSource = { getRepository: (entity: unknown) => repositories.get(entity) };
  const approvals = { isAvailable: async () => s.approveAvailable ?? false };
  const passkeys = { count: async () => s.passkeys ?? 0 };
  const inapp = { isAvailable: async () => s.inappAvailable ?? false };
  return new MfaMethodsService(dataSource as unknown as DataSource, mfa as unknown as MfaService, settings as unknown as SettingsService, approvals as unknown as ApprovalsService, passkeys as unknown as PasskeysService, inapp as unknown as InAppAuthenticatorService);
}

const phone = { phone: '+639171234567', phoneVerifiedAt: new Date() };
const verified = { emailVerifiedAt: new Date() };

describe('MfaMethodsService', () => {
  it('has no methods for a user who enrolled nothing', async () => {
    const resolved = await setup().resolve('u1', 'login');
    expect(resolved.methods).toEqual([]);
    expect(resolved.hasEnrolledMethod).toBe(false);
  });

  it('offers a verified phone as sms with a masked target', async () => {
    const resolved = await setup({ user: phone }).resolve('u1', 'login');
    expect(resolved.methods).toEqual([{ type: 'sms', target: '+63•••••4567' }]);
    expect(resolved.hasEnrolledMethod).toBe(true);
  });

  it('does not count an unverified phone', async () => {
    const resolved = await setup({ user: { phone: '+639171234567', phoneVerifiedAt: null } }).resolve('u1', 'login');
    expect(resolved.methods).toEqual([]);
  });

  it('never asks for an email code when nothing is required or set up, until the user picks email', async () => {
    const resolved = await setup({ user: verified }).resolve('u1', 'login');
    expect(resolved.methods).toEqual([]);
    expect(resolved.hasEnrolledMethod).toBe(false);
    const opted = await setup({ user: verified, preferences: { login: ['email'] } }).resolve('u1', 'login');
    expect(opted.methods).toEqual([{ type: 'email', target: 'a•••@example.com' }]);
    expect(opted.hasEnrolledMethod).toBe(true);
  });

  it('never counts email when the address is not verified', async () => {
    const resolved = await setup({ user: { emailVerifiedAt: null }, preferences: { login: ['email'] } }).resolve('u1', 'login');
    expect(resolved.methods).toEqual([]);
  });

  describe('after a password reset by email', () => {
    const types = async (s: Scenario, options?: Parameters<MfaMethodsService['resolve']>[2]) => (await setup({ user: verified, passwordReset: true, ...s }).resolve('u1', 'login', options)).methods.map((m) => m.type);

    it('does not offer email to someone with a stronger method, so a mailbox alone is not enough', async () => {
      expect(await types({ totp: true })).toEqual(['totp']);
      expect(await types({ totp: true, preferences: { login: ['email', 'totp'] } })).toEqual(['totp']);
      expect(await types({ passkeys: 1, required: true })).toEqual(['passkey']);
    });

    it('still offers it to someone who has nothing else, and shows it in the settings', async () => {
      expect(await types({ required: true })).toEqual(['email']);
      expect(await types({ totp: true }, { approve: 'listing' })).toContain('email');
    });
  });

  describe('without an order of their own', () => {
    const everything: Scenario = { user: { ...phone, ...verified }, totp: true, backupCodes: 3, passkeys: 1 };
    const order = async (s: Scenario) => (await setup(s).resolve('u1', 'login', { approve: 'listing' })).methods.map((m) => m.type);

    it('follows the organization order exactly, email included', async () => {
      const allowed: MfaMethodType[] = ['approve', 'totp', 'email', 'sms', 'passkey', 'backup'];
      expect(await order({ ...everything, allowed: { login: allowed } })).toEqual(allowed);
      expect(await order({ ...everything, allowed: { login: allowed }, preferences: { login: [] } })).toEqual(allowed);
    });

    it('only leaves out what they have not set up', async () => {
      expect(await order({ user: verified, totp: true, allowed: { login: ['approve', 'totp', 'email', 'sms', 'passkey', 'backup'] } })).toEqual(['approve', 'totp', 'email']);
    });

    it('is asked for the strongest method first by default', async () => {
      expect(await order(everything)).toEqual(['totp', 'passkey', 'approve', 'email', 'sms', 'backup']);
    });
  });

  it('does not offer email to someone whose own order leaves it out', async () => {
    const own = { user: verified, totp: true, preferences: { login: ['totp' as const], sensitive: ['email' as const] } };
    expect((await setup(own).resolve('u1', 'login')).methods.map((m) => m.type)).toEqual(['totp']);
    expect((await setup(own).resolve('u1', 'sensitive')).methods.map((m) => m.type)).toEqual(['email', 'totp']);
  });

  describe('when sign-in verification is required and nothing is set up', () => {
    const types = async (scenario: Scenario, context: 'login' | 'sensitive' = 'login') => (await setup({ required: true, user: verified, ...scenario }).resolve('u1', context)).methods.map((m) => m.type);

    it('offers a code to the verified email, so nobody is locked out', async () => {
      expect(await types({})).toEqual(['email']);
    });

    it('asks for a stronger method first once there is one, with email as the other way', async () => {
      expect(await types({ totp: true })).toEqual(['totp', 'email']);
      expect(await types({ user: phone })).toEqual(['sms']);
    });

    it('does not offer an unverified, disallowed or switched-off email', async () => {
      expect(await types({ user: { emailVerifiedAt: null } })).toEqual([]);
      expect(await types({ allowed: { login: ['totp'] } })).toEqual([]);
      const off = await setup({ required: true, user: verified, disabled: ['mfa.email'] }).resolve('u1', 'login');
      expect(off).toMatchObject({ methods: [], droppedByFeature: true });
    });

    it('offers it for sensitive actions too, so a new account is not stuck', async () => {
      expect(await types({}, 'sensitive')).toEqual(['email']);
      expect(await types({ user: { emailVerifiedAt: null } }, 'sensitive')).toEqual([]);
    });

    it('falls back to it when nothing in their own order works any more', async () => {
      expect(await types({ preferences: { login: ['totp'] } })).toEqual(['email']);
    });
  });

  it('offers backup codes only with an authenticator and codes left', async () => {
    expect((await setup({ totp: true, backupCodes: 3 }).resolve('u1', 'login')).methods.map((m) => m.type)).toEqual(['totp', 'backup']);
    expect((await setup({ totp: true, backupCodes: 0 }).resolve('u1', 'login')).methods.map((m) => m.type)).toEqual(['totp']);
  });

  it('orders by the user preferences first, then the organization order', async () => {
    const resolved = await setup({ user: phone, totp: true, backupCodes: 2, preferences: { login: ['sms'] } }).resolve('u1', 'login');
    expect(resolved.methods.map((m) => m.type)).toEqual(['sms', 'totp', 'backup']);
  });

  it('drops methods the organization does not allow in the context', async () => {
    const resolved = await setup({ user: phone, totp: true, allowed: { login: ['totp'] } }).resolve('u1', 'login');
    expect(resolved.methods.map((m) => m.type)).toEqual(['totp']);
  });

  it('drops a method whose feature switch is off and says so', async () => {
    const resolved = await setup({ user: phone, totp: true, disabled: ['mfa.sms'] }).resolve('u1', 'login');
    expect(resolved.methods.map((m) => m.type)).toEqual(['totp']);
    expect(resolved.droppedByFeature).toBe(true);
    expect(resolved.hasEnrolledMethod).toBe(true);
  });

  it('reports when every method was dropped by switches', async () => {
    const resolved = await setup({ user: phone, disabled: ['mfa.sms'] }).resolve('u1', 'login');
    expect(resolved.methods).toEqual([]);
    expect(resolved.droppedByFeature).toBe(true);
  });

  it('reports available methods separately from enrolled ones', async () => {
    const { enrolled, available } = await setup({ user: verified }).enrolled('u1');
    expect(enrolled.email).toBe(false);
    expect(available.email).toBe(true);
  });
});

describe('MfaMethodsService: approve on another device', () => {
  const requester = { deviceIdHash: 'd1', userAgent: 'ua', ip: '1.2.3.4' };
  const types = async (s: Scenario, options?: Parameters<MfaMethodsService['resolve']>[2]) => (await setup(s).resolve('u1', 'login', options)).methods.map((m) => m.type);

  it('is never offered unless the caller asks for it', async () => {
    expect(await types({ totp: true, approveAvailable: true })).toEqual(['totp']);
  });

  it('is offered last when another session can answer', async () => {
    expect(await types({ totp: true, approveAvailable: true }, { approve: requester })).toEqual(['totp', 'approve']);
  });

  it('is left out when no other session can answer', async () => {
    expect(await types({ totp: true, approveAvailable: false }, { approve: requester })).toEqual(['totp']);
  });

  it('is left out when the policy does not allow it or its switch is off', async () => {
    expect(await types({ totp: true, approveAvailable: true, allowed: { login: ['totp'] } }, { approve: requester })).toEqual(['totp']);
    const off = await setup({ totp: true, approveAvailable: true, disabled: ['mfa.approve'] }).resolve('u1', 'login', { approve: requester });
    expect(off.methods.map((m) => m.type)).toEqual(['totp']);
    expect(off.droppedByFeature).toBe(true);
  });

  it('follows the order the user chose, and shows in the listing without a check', async () => {
    expect(await types({ totp: true, preferences: { login: ['approve', 'totp'] }, approveAvailable: true }, { approve: requester })).toEqual(['approve', 'totp']);
    expect(await types({ totp: true, approveAvailable: false }, { approve: 'listing' })).toEqual(['totp', 'approve']);
  });

  it('does not count as an enrolled method, so it never causes a challenge on its own', async () => {
    const resolved = await setup({ approveAvailable: true }).resolve('u1', 'login', { approve: requester });
    expect(resolved.hasEnrolledMethod).toBe(false);
  });

  it('keeps the email fallback of a required login when only approve is left', async () => {
    const resolved = await setup({ required: true, user: verified, approveAvailable: true }).resolve('u1', 'login', { approve: requester });
    expect(resolved.methods.map((m) => m.type)).toEqual(['approve', 'email']);
  });
});

describe('MfaMethodsService: passkey', () => {
  const types = async (scenario: Scenario, context: 'login' | 'sensitive' = 'login') => (await setup(scenario).resolve('u1', context)).methods.map((m) => m.type);

  it('is enrolled once the user has a passkey, and counts as a method that causes a challenge', async () => {
    const none = await setup().enrolled('u1');
    expect(none.enrolled.passkey).toBe(false);
    expect(none.available.passkey).toBe(false);
    const one = await setup({ passkeys: 1 }).enrolled('u1');
    expect(one.enrolled.passkey).toBe(true);
    expect(one.available.passkey).toBe(true);
    const resolved = await setup({ passkeys: 2 }).resolve('u1', 'login');
    expect(resolved.methods).toEqual([{ type: 'passkey' }]);
    expect(resolved.hasEnrolledMethod).toBe(true);
  });

  it('is listed in every context the organization allows it for, after the other methods by default', async () => {
    for (const context of ['login', 'sensitive'] as const) {
      expect(await types({ passkeys: 1, totp: true }, context)).toEqual(['totp', 'passkey']);
    }
    expect(DEFAULT_SETTINGS.security.mfa.contexts.login.allowedMethods).toContain('passkey');
    expect(DEFAULT_SETTINGS.security.mfa.contexts.sensitive.allowedMethods).toContain('passkey');
  });

  it('follows the order the user chose', async () => {
    expect(await types({ passkeys: 1, totp: true, preferences: { login: ['passkey', 'totp'] } })).toEqual(['passkey', 'totp']);
  });

  it('is left out when the policy does not allow it, and when its switch is off', async () => {
    expect(await types({ passkeys: 1, totp: true, allowed: { sensitive: ['totp'] } }, 'sensitive')).toEqual(['totp']);
    const off = await setup({ passkeys: 1, totp: true, disabled: ['mfa.passkey'] }).resolve('u1', 'login');
    expect(off.methods.map((m) => m.type)).toEqual(['totp']);
    expect(off.droppedByFeature).toBe(true);
    const only = await setup({ passkeys: 1, disabled: ['mfa.passkey'] }).resolve('u1', 'login');
    expect(only.methods).toEqual([]);
    expect(only.droppedByFeature).toBe(true);
  });
});

describe('MfaMethodsService: in-app authenticator', () => {
  const requester = { deviceIdHash: 'd1', userAgent: 'ua', ip: '1.2.3.4' };
  const types = async (scenario: Scenario, options?: Parameters<MfaMethodsService['resolve']>[2], context: 'login' | 'sensitive' = 'login') =>
    (await setup(scenario).resolve('u1', context, options)).methods.map((m) => m.type);

  it('is offered when it is on, allowed, and another session could show a code, after approve by default', async () => {
    expect(DEFAULT_SETTINGS.security.mfa.contexts.login.allowedMethods.indexOf('inapp')).toBe(DEFAULT_SETTINGS.security.mfa.contexts.login.allowedMethods.indexOf('approve') + 1);
    expect(await types({ totp: true, inapp: true, inappAvailable: true }, { approve: requester })).toEqual(['totp', 'inapp']);
    expect(await types({ totp: true, inapp: true, inappAvailable: true }, { approve: requester }, 'sensitive')).toEqual(['totp', 'inapp']);
  });

  it('is not offered when the person has it off', async () => {
    expect(await types({ totp: true, inapp: false, inappAvailable: true }, { approve: requester })).toEqual(['totp']);
    expect(await types({ totp: true }, { approve: 'listing' })).toEqual(['totp', 'approve']);
  });

  it('is not offered when no other session could show a code', async () => {
    expect(await types({ totp: true, inapp: true, inappAvailable: false }, { approve: requester })).toEqual(['totp']);
  });

  it('is not offered when the organization does not allow it in that context or the feature switch is off', async () => {
    expect(await types({ totp: true, inapp: true, inappAvailable: true, allowed: { login: ['totp'] } }, { approve: requester })).toEqual(['totp']);
    const off = await setup({ totp: true, inapp: true, inappAvailable: true, disabled: ['mfa.inapp'] }).resolve('u1', 'login', { approve: requester });
    expect(off.methods.map((m) => m.type)).toEqual(['totp']);
    expect(off.droppedByFeature).toBe(true);
  });

  it('is listed in the settings without a check, and follows the person order', async () => {
    expect(await types({ totp: true, inapp: true }, { approve: 'listing' })).toEqual(['totp', 'approve', 'inapp']);
    expect(await types({ totp: true, inapp: true, inappAvailable: true, preferences: { login: ['inapp', 'totp'] } }, { approve: requester })).toEqual(['inapp', 'totp']);
  });

  it('never counts as an enrolled method, so it never causes a challenge or replaces the email fallback', async () => {
    const alone = await setup({ inapp: true, inappAvailable: true }).resolve('u1', 'login', { approve: requester });
    expect(alone.hasEnrolledMethod).toBe(false);
    const required = await setup({ required: true, user: verified, inapp: true, inappAvailable: true }).resolve('u1', 'login', { approve: requester });
    expect(required.methods.map((m) => m.type)).toEqual(['inapp', 'email']);
    expect(required.hasEnrolledMethod).toBe(false);
    const withPhone = await setup({ user: { ...phone, ...verified }, inapp: true, inappAvailable: true, preferences: { login: ['email'] } }).resolve('u1', 'login', { approve: requester });
    expect(withPhone.methods.map((m) => m.type)).toContain('email');
  });
});

describe('offeredMethods', () => {
  const of = (...types: string[]) => offeredMethods(types.map((type) => ({ type })) as never);

  it('offers both authenticators as one, where the first of them was', () => {
    expect(of('passkey', 'totp', 'approve', 'inapp', 'email')).toEqual([{ type: 'passkey' }, { type: 'totp', inApp: true }, { type: 'approve' }, { type: 'email' }]);
    expect(of('inapp', 'email', 'totp')).toEqual([{ type: 'totp', inApp: true }, { type: 'email' }]);
  });

  it('leaves a list with one of them, or none, as it is', () => {
    expect(of('inapp', 'email')).toEqual([{ type: 'inapp' }, { type: 'email' }]);
    expect(of('totp')).toEqual([{ type: 'totp' }]);
    expect(of('sms')).toEqual([{ type: 'sms' }]);
  });
});
