import type { ConfigService } from '@nestjs/config';
import type { AuditService } from '../audit/audit.service.js';
import { ApiException } from '../common/http/api-exception.js';
import type { Env } from '../config/env.js';
import { FeatureDisabledException } from '../settings/feature.js';
import { DEFAULT_SETTINGS } from '../settings/settings.schemas.js';
import type { SettingsService } from '../settings/settings.service.js';
import type { AuthUser } from './auth-user.js';
import type { ApprovalsService } from './approvals.service.js';
import type { MfaChallengeService } from './mfa-challenge.service.js';
import type { MfaMethodsService, ResolvedMethods } from './mfa-methods.service.js';
import { StepUpService } from './step-up.js';

const user = { id: 'u1', sessionId: 'sid-1' } as AuthUser;

function setup(options: { required?: boolean; resolved?: Partial<ResolvedMethods> } = {}) {
  const policy = structuredClone(DEFAULT_SETTINGS.security.mfa);
  policy.contexts.sensitive.required = options.required ?? true;
  const resolved: ResolvedMethods = {
    policy: policy.contexts.sensitive,
    enrolled: { sms: false, email: false, totp: true, backup: false, approve: true, passkey: false, inapp: false },
    methods: [{ type: 'totp' }],
    droppedByFeature: false,
    hasEnrolledMethod: true,
    ...options.resolved,
  };
  const settings = { mfaPolicy: async () => policy };
  const methods = { resolve: vi.fn(async () => resolved) };
  const challenge = {
    createSession: vi.fn(async () => 'mfa-token'),
    verifyFactor: vi.fn(async (_token: string, method: string) => ({ session: { context: 'sensitive' }, user: { id: 'u1' }, method })),
    startApproval: vi.fn(async (..._args: unknown[]) => ({ number: 42, expiresInSeconds: 120, pollAfterSeconds: 2 })),
  };
  const audit = { record: vi.fn(async (_entry: unknown) => undefined) };
  const approvals = { requesterOf: vi.fn(async () => ({ deviceIdHash: 'mine', userAgent: 'ua', ip: '1.2.3.4', sessionId: 's1' })) };
  const config = { get: (key: string) => ({ JWT_ACCESS_SECRET: 'k'.repeat(48), JWT_ISSUER: 'iss', JWT_AUDIENCE: 'aud' })[key] } as unknown as ConfigService<Env, true>;
  const service = new StepUpService(config, settings as unknown as SettingsService, methods as unknown as MfaMethodsService, challenge as unknown as MfaChallengeService, audit as unknown as AuditService, approvals as unknown as ApprovalsService);
  return { service, methods, challenge, audit };
}

const codeOf = (error: unknown) => (error as ApiException).getResponse() as { errorCode: string };

describe('StepUpService', () => {
  it('starts a challenge with the methods to offer', async () => {
    const { service, challenge } = setup();
    expect(await service.start(user, 'sensitive')).toEqual({ mfaToken: 'mfa-token', methods: [{ type: 'totp' }] });
    expect(challenge.createSession).toHaveBeenCalledWith({ userId: 'u1', kind: 'step_up', context: 'sensitive', device: { ip: '1.2.3.4', userAgent: 'ua', deviceIdHash: 'mine' } });
  });

  it('answers a null token when the policy does not ask and the user has no method', async () => {
    const { service } = setup({ required: false, resolved: { hasEnrolledMethod: false, methods: [] } });
    expect(await service.start(user, 'sensitive')).toEqual({ stepUpToken: null });
  });

  it('starts an email check for a user with only a verified email when the policy requires one', async () => {
    const email = { hasEnrolledMethod: false, methods: [{ type: 'email' as const, target: 'a•••@example.com' }] };
    expect(await setup({ resolved: email }).service.start(user, 'sensitive')).toMatchObject({ mfaToken: 'mfa-token', methods: email.methods });
    const error = await setup({ resolved: email }).service.assert(user, undefined, 'sensitive').catch((e: unknown) => e);
    expect(codeOf(error).errorCode).toBe('step_up_required');
    expect(await setup({ required: false, resolved: email }).service.start(user, 'sensitive')).toEqual({ stepUpToken: null });
  });

  it('still lets a user with a method step up when the policy is relaxed', async () => {
    const { service } = setup({ required: false });
    expect(await service.start(user, 'sensitive')).toMatchObject({ mfaToken: 'mfa-token' });
  });

  it('issues a token that is valid for the same user, context and session only', async () => {
    const { service } = setup();
    const { stepUpToken } = await service.verify(user, 'mfa-token', 'totp', '123456');
    expect(await service.isValid(user, stepUpToken, 'sensitive')).toBe(true);
    expect(await service.isValid(user, stepUpToken, 'other' as 'sensitive')).toBe(false);
    expect(await service.isValid({ ...user, id: 'u2' } as AuthUser, stepUpToken, 'sensitive')).toBe(false);
    expect(await service.isValid({ ...user, sessionId: 'sid-2' } as AuthUser, stepUpToken, 'sensitive')).toBe(false);
  });

  it('rejects missing, malformed or foreign tokens', async () => {
    const { service } = setup();
    expect(await service.isValid(user, undefined, 'sensitive')).toBe(false);
    expect(await service.isValid(user, 'abc.def.ghi', 'sensitive')).toBe(false);
    expect(await service.isValid(user, 'x'.repeat(5000), 'sensitive')).toBe(false);
  });

  it('asks for a step-up when the policy requires it and no valid token came', async () => {
    const error = await setup().service.assert(user, undefined, 'sensitive').catch((e: unknown) => e);
    expect((error as ApiException).getStatus()).toBe(403);
    expect(codeOf(error).errorCode).toBe('step_up_required');
  });

  it('passes with a valid token', async () => {
    const { service } = setup();
    const { stepUpToken } = await service.verify(user, 'mfa-token', 'totp', '123456');
    await expect(service.assert(user, stepUpToken, 'sensitive')).resolves.toBeUndefined();
  });

  it('a strict check is real even when the policy asks for nothing, and refuses someone with nothing to verify with', async () => {
    const relaxed = setup({ required: false });
    const error = await relaxed.service.assert(user, undefined, 'sensitive', { force: true, strict: true }).catch((e: unknown) => e);
    expect(codeOf(error).errorCode).toBe('step_up_required');
    const { stepUpToken } = await relaxed.service.verify(user, 'mfa-token', 'totp', '123456');
    await expect(relaxed.service.assert(user, stepUpToken, 'sensitive', { force: true, strict: true })).resolves.toBeUndefined();

    const nothing = setup({ required: false, resolved: { hasEnrolledMethod: false, methods: [] } });
    // A plain forced check lets this person through; a strict one says to set up a method first.
    await expect(nothing.service.assert(user, undefined, 'sensitive', { force: true })).resolves.toBeUndefined();
    const refused = await nothing.service.assert(user, undefined, 'sensitive', { force: true, strict: true }).catch((e: unknown) => e);
    expect((refused as ApiException).getStatus()).toBe(403);
    expect(codeOf(refused).errorCode).toBe('mfa_method_unavailable');
  });

  it('tells the check which session asks, so that session can never confirm itself', async () => {
    const { service, challenge } = setup();
    await service.verify(user, 'mfa-token', 'inapp', '123456');
    expect(challenge.verifyFactor).toHaveBeenCalledWith('mfa-token', 'inapp', '123456', 'step_up', 'u1', 'sid-1');
  });

  it('refuses an app session, whatever the check', async () => {
    const app = { ...user, clientId: 'app-1' } as AuthUser;
    const error = await setup({ required: false }).service.assert(app, undefined, 'sensitive', { force: true, strict: true }).catch((e: unknown) => e);
    expect(codeOf(error).errorCode).toBe('app_session_not_allowed');
  });

  it('passes without a token when the policy does not require one', async () => {
    await expect(setup({ required: false }).service.assert(user, undefined, 'sensitive')).resolves.toBeUndefined();
  });

  it('demands a token for forced actions even when the policy is relaxed', async () => {
    const error = await setup({ required: false }).service.assert(user, undefined, 'sensitive', { force: true }).catch((e: unknown) => e);
    expect(codeOf(error).errorCode).toBe('step_up_required');
  });

  it('lets a user with no method make their first enrollment (bootstrap) but nothing else', async () => {
    const none = { hasEnrolledMethod: false, methods: [] as ResolvedMethods['methods'] };
    await expect(setup({ resolved: none }).service.assert(user, undefined, 'sensitive', { bootstrap: true })).resolves.toBeUndefined();
    const error = await setup({ resolved: none }).service.assert(user, undefined, 'sensitive').catch((e: unknown) => e);
    expect((error as ApiException).getStatus()).toBe(403);
    expect(codeOf(error).errorCode).toBe('mfa_method_unavailable');
  });

  it('asks for the email code before a first enrollment when there is a verified email', async () => {
    const email = { hasEnrolledMethod: false, methods: [{ type: 'email' as const, target: 'a•••@example.com' }] };
    const error = await setup({ resolved: email }).service.assert(user, undefined, 'sensitive', { bootstrap: true }).catch((e: unknown) => e);
    expect(codeOf(error).errorCode).toBe('step_up_required');
  });

  it('never lets an app session do a sensitive action, even with a valid token or a relaxed policy', async () => {
    const app = { ...user, clientId: 'app-1' } as AuthUser;
    const { service } = setup();
    const { stepUpToken } = await service.verify(app, 'mfa-token', 'totp', '123456');
    for (const run of [service.assert(app, stepUpToken, 'sensitive'), setup({ required: false }).service.assert(app, undefined, 'sensitive')]) {
      expect(codeOf(await run.catch((e: unknown) => e)).errorCode).toBe('app_session_not_allowed');
    }
  });

  it('still asks users who have a method to step up on bootstrap routes', async () => {
    const error = await setup().service.assert(user, undefined, 'sensitive', { bootstrap: true }).catch((e: unknown) => e);
    expect(codeOf(error).errorCode).toBe('step_up_required');
  });

  it('fails closed with 503 when every method was switched off', async () => {
    const dropped = { hasEnrolledMethod: true, methods: [] as ResolvedMethods['methods'], droppedByFeature: true };
    const error = await setup({ resolved: dropped }).service.assert(user, undefined, 'sensitive').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FeatureDisabledException);
    await expect(setup({ resolved: dropped }).service.start(user, 'sensitive')).rejects.toBeInstanceOf(FeatureDisabledException);
  });

  it('records what the check is for, and an unknown action as unknown', async () => {
    const { service, audit } = setup();
    await service.start(user, 'sensitive', 'sessions.revoke');
    await service.start(user, 'sensitive', '<script>alert(1)</script>');
    await service.start(user, 'sensitive');
    const details = audit.record.mock.calls.map(([entry]) => (entry as { details: unknown }).details);
    expect(details).toEqual([
      { context: 'sensitive', action: 'sessions.revoke' },
      { context: 'sensitive', action: 'unknown' },
      { context: 'sensitive', action: 'unknown' },
    ]);
  });

  it('hands only a known action to the approval request', async () => {
    const { service, challenge } = setup();
    await service.startApproval(user, 'mfa-token', 'users.delete');
    await service.startApproval(user, 'mfa-token', 'free text from the browser');
    expect(challenge.startApproval).toHaveBeenNthCalledWith(1, 'mfa-token', 'step_up', expect.objectContaining({ sessionId: 's1', action: 'users.delete' }), 'u1');
    expect(challenge.startApproval).toHaveBeenNthCalledWith(2, 'mfa-token', 'step_up', expect.objectContaining({ action: null }), 'u1');
  });

  it('audits the verified step-up', async () => {
    const { service, audit } = setup();
    await service.verify(user, 'mfa-token', 'totp', '123456');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:step-up', outcome: 'success', details: { context: 'sensitive', method: 'totp' } }));
  });
});
