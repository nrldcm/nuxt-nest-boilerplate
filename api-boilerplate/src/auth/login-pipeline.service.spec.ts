import type { DataSource } from 'typeorm';
import type { AuditService } from '../audit/audit.service.js';
import { ApiException } from '../common/http/api-exception.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { FeatureDisabledException } from '../settings/feature.js';
import type { MaintenanceService } from '../settings/maintenance.service.js';
import { DEFAULT_SETTINGS } from '../settings/settings.schemas.js';
import type { SettingsService } from '../settings/settings.service.js';
import { UserEntity } from '../users/entities/user.entity.js';
import type { AuthUserLoader } from './auth-user.loader.js';
import type { DevicesService } from './devices.service.js';
import { UserSecuritySettingsEntity } from './entities/user-security.entities.js';
import { LoginPipeline } from './login-pipeline.service.js';
import type { MfaChallengeService } from './mfa-challenge.service.js';
import type { MfaMethodsService, ResolvedMethods } from './mfa-methods.service.js';
import type { SessionIssuer } from './session-issuer.js';

vi.mock('../common/web-url.js', () => ({ webUrl: (path: string) => `https://web.test${path}` }));

const user = { id: 'u1', email: 'ana@example.com', firstName: 'Ana' } as UserEntity;
const device = { deviceId: 'dev-1', ip: '10.0.0.1', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120' };
const TOKENS = { tokenType: 'Bearer', accessToken: 'a', refreshToken: 'r', expiresIn: 900 };

interface Options {
  resolved?: Partial<ResolvedMethods>;
  required?: boolean;
  trusted?: boolean;
  blocked?: boolean;
  rememberDays?: number;
  isNew?: boolean;
  orgAlerts?: boolean;
  userAlerts?: boolean;
  maintenanceError?: Error;
}

function setup(o: Options = {}) {
  const policy = { required: o.required ?? false, allowedMethods: ['sms', 'email', 'totp', 'backup'] as const };
  const resolved: ResolvedMethods = {
    policy: policy as unknown as ResolvedMethods['policy'],
    enrolled: { sms: false, email: false, totp: false, backup: false, approve: true, passkey: false, inapp: false },
    methods: [],
    droppedByFeature: false,
    hasEnrolledMethod: false,
    ...o.resolved,
  };
  const users = { update: vi.fn(async () => ({ affected: 1 })), findOneByOrFail: vi.fn(async () => user) };
  const security = { findOneBy: vi.fn(async () => (o.userAlerts === undefined ? null : { newDeviceAlerts: o.userAlerts })) };
  const repos = new Map<unknown, unknown>([
    [UserEntity, users],
    [UserSecuritySettingsEntity, security],
  ]);
  const methods = { resolve: vi.fn(async () => resolved) };
  const challenges = { createSession: vi.fn(async () => 'mfa-token'), findSession: vi.fn() };
  const devices = {
    isTrusted: vi.fn(async () => o.trusted ?? false),
    isBlocked: vi.fn(async () => o.blocked ?? false),
    hashDeviceId: vi.fn((id: string | null) => (id ? `hash:${id}` : null)),
    recordLogin: vi.fn(async () => ({ isNew: o.isNew ?? false, label: 'Chrome on Windows', trusted: false, deviceIdHash: 'hash:dev-1' })),
  };
  const issuer = { issue: vi.fn(async () => TOKENS) };
  const settings = {
    mfaPolicy: async () => ({ ...DEFAULT_SETTINGS.security.mfa, rememberDeviceDays: o.rememberDays ?? 30 }),
    notifications: async () => ({ ...DEFAULT_SETTINGS.notifications, newDeviceAlerts: o.orgAlerts ?? true }),
  };
  const maintenance = { assertUserAllowed: vi.fn(async () => void (o.maintenanceError && Promise.reject(o.maintenanceError))) };
  if (o.maintenanceError) maintenance.assertUserAllowed.mockRejectedValue(o.maintenanceError);
  const loader = { load: vi.fn(async () => ({ user: { roles: [{ name: 'viewer' }] } })) };
  const notifications = { send: vi.fn(async (_input: unknown) => ({ id: 'n', status: 'sent', provider: null })) };
  const audit = { record: vi.fn(async (_entry: unknown) => undefined) };
  const pipeline = new LoginPipeline(
    { getRepository: (entity: unknown) => repos.get(entity) } as unknown as DataSource,
    methods as unknown as MfaMethodsService,
    challenges as unknown as MfaChallengeService,
    devices as unknown as DevicesService,
    issuer as unknown as SessionIssuer,
    settings as unknown as SettingsService,
    maintenance as unknown as MaintenanceService,
    loader as unknown as AuthUserLoader,
    notifications as unknown as NotificationsService,
    audit as unknown as AuditService,
  );
  return { pipeline, users, challenges, devices, issuer, maintenance, notifications, audit };
}

const failure = (promise: Promise<unknown>) => promise.then(() => undefined, (e: unknown) => e);
const body = (error: unknown) => (error as ApiException).getResponse() as { errorCode: string; extra?: { mfaToken: string; methods: unknown[] } };

describe('LoginPipeline.complete', () => {
  it('issues tokens at once when no second factor applies', async () => {
    const { pipeline, issuer, users, audit } = setup();
    expect(await pipeline.complete(user, device, 'password')).toEqual(TOKENS);
    expect(issuer.issue).toHaveBeenCalledWith({ userId: 'u1', firstFactor: 'password', mfaMethod: undefined, deviceIdHash: 'hash:dev-1', ip: '10.0.0.1', userAgent: device.userAgent });
    expect(users.update).toHaveBeenCalledWith({ id: 'u1' }, expect.objectContaining({ failedLoginCount: 0, lockedUntil: null }));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:login', outcome: 'success', details: expect.objectContaining({ mfa: false, firstFactor: 'password' }) }));
  });

  it('answers 401 mfa_required with an mfaToken and the methods when the user has a method', async () => {
    const methods = [{ type: 'totp' as const }];
    const { pipeline, issuer, challenges } = setup({ resolved: { methods, hasEnrolledMethod: true } });
    const error = await failure(pipeline.complete(user, device, 'google'));
    expect((error as ApiException).getStatus()).toBe(401);
    expect(body(error)).toMatchObject({ errorCode: 'mfa_required', extra: { mfaToken: 'mfa-token', methods } });
    expect(issuer.issue).not.toHaveBeenCalled();
    expect(challenges.createSession).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1', kind: 'login', firstFactor: 'google', device: expect.objectContaining({ deviceIdHash: 'hash:dev-1' }) }));
  });

  it('refuses a blocked device before anything else, and leaves a trace', async () => {
    const { pipeline, issuer, challenges, audit } = setup({ resolved: { methods: [{ type: 'totp' }], hasEnrolledMethod: true }, trusted: true, blocked: true });
    const error = await failure(pipeline.complete(user, device, 'password'));
    expect((error as ApiException).getStatus()).toBe(403);
    expect(body(error)).toMatchObject({ errorCode: 'device_blocked' });
    const half = { firstFactor: 'password', ip: null, userAgent: null, deviceIdHash: null };
    expect((await failure(pipeline.finishMfaLogin('u1', half, 'totp', false, device)) as ApiException).getStatus()).toBe(403);
    expect(issuer.issue).not.toHaveBeenCalled();
    expect(challenges.createSession).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:login', outcome: 'denied', details: expect.objectContaining({ reason: 'device-blocked' }) }));
  });

  it('skips the challenge on a remembered device', async () => {
    const { pipeline, issuer } = setup({ resolved: { methods: [{ type: 'totp' }], hasEnrolledMethod: true }, trusted: true });
    expect(await pipeline.complete(user, device, 'password')).toEqual(TOKENS);
    expect(issuer.issue).toHaveBeenCalled();
  });

  it('never trusts a device when remember-device is off', async () => {
    const { pipeline, devices } = setup({ resolved: { methods: [{ type: 'totp' }], hasEnrolledMethod: true }, trusted: true, rememberDays: 0 });
    expect(body(await failure(pipeline.complete(user, device, 'password'))).errorCode).toBe('mfa_required');
    expect(devices.isTrusted).not.toHaveBeenCalled();
  });

  it('refuses with 403 when the policy requires MFA and the user has no method', async () => {
    const { pipeline, issuer } = setup({ required: true });
    const error = await failure(pipeline.complete(user, device, 'password'));
    expect((error as ApiException).getStatus()).toBe(403);
    expect(body(error).errorCode).toBe('mfa_method_unavailable');
    expect(issuer.issue).not.toHaveBeenCalled();
  });

  it('never signs in with the password alone when the policy allows none of the methods the user set up', async () => {
    const { pipeline, issuer } = setup({ required: false, resolved: { methods: [], hasEnrolledMethod: true } });
    expect(body(await failure(pipeline.complete(user, device, 'password'))).errorCode).toBe('mfa_method_unavailable');
    expect(issuer.issue).not.toHaveBeenCalled();
  });

  it('fails closed with 503 when every method is switched off', async () => {
    const { pipeline, issuer } = setup({ resolved: { methods: [], hasEnrolledMethod: true, droppedByFeature: true } });
    expect(await failure(pipeline.complete(user, device, 'password'))).toBeInstanceOf(FeatureDisabledException);
    expect(issuer.issue).not.toHaveBeenCalled();
  });

  it('stops before anything else when maintenance excludes the user', async () => {
    const { pipeline, issuer, challenges } = setup({ maintenanceError: new ApiException(503, 'maintenance', 'Maintenance') });
    expect(body(await failure(pipeline.complete(user, device, 'password'))).errorCode).toBe('maintenance');
    expect(issuer.issue).not.toHaveBeenCalled();
    expect(challenges.createSession).not.toHaveBeenCalled();
  });

  it('alerts on a new device by email and audits it', async () => {
    const { pipeline, notifications, audit } = setup({ isNew: true });
    await pipeline.complete(user, device, 'password');
    expect(notifications.send).toHaveBeenCalledWith(expect.objectContaining({ channel: 'email', to: 'ana@example.com', template: 'new-device-login' }));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:new-device' }));
  });

  it('sends no alert for a known device', async () => {
    const { pipeline, notifications } = setup({ isNew: false });
    await pipeline.complete(user, device, 'password');
    expect(notifications.send).not.toHaveBeenCalled();
  });

  it.each([
    ['the organization turned alerts off', { orgAlerts: false }],
    ['the user opted out', { userAlerts: false }],
  ])('sends no email but still audits when %s', async (_, options) => {
    const { pipeline, notifications, audit } = setup({ isNew: true, ...options });
    await pipeline.complete(user, device, 'password');
    expect(notifications.send).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:new-device' }));
  });
});

describe('LoginPipeline.complete: a passkey as the first factor', () => {
  const required = { required: true, resolved: { methods: [{ type: 'totp' as const }], hasEnrolledMethod: true } };

  it('is also the second check when the device verified the person: no challenge, and the session says so', async () => {
    const { pipeline, issuer, challenges, audit } = setup(required);
    expect(await pipeline.complete(user, device, 'passkey', { satisfiesMfa: true })).toEqual(TOKENS);
    expect(challenges.createSession).not.toHaveBeenCalled();
    expect(issuer.issue).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1', firstFactor: 'passkey', mfaMethod: 'passkey', deviceIdHash: 'hash:dev-1' }));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:login', outcome: 'success', details: expect.objectContaining({ mfa: 'passkey', firstFactor: 'passkey' }) }));
  });

  it('still goes through every check of the pipeline: blocked devices, maintenance and the new-device alert', async () => {
    const blocked = setup({ ...required, blocked: true });
    expect(((await failure(blocked.pipeline.complete(user, device, 'passkey', { satisfiesMfa: true }))) as ApiException).getStatus()).toBe(403);
    expect(blocked.issuer.issue).not.toHaveBeenCalled();

    const maintenance = setup({ ...required, maintenanceError: new ApiException(503, 'maintenance', 'Back soon') });
    expect(body(await failure(maintenance.pipeline.complete(user, device, 'passkey', { satisfiesMfa: true })))).toMatchObject({ errorCode: 'maintenance' });
    expect(maintenance.issuer.issue).not.toHaveBeenCalled();

    const fresh = setup({ ...required, isNew: true });
    await fresh.pipeline.complete(user, device, 'passkey', { satisfiesMfa: true });
    expect(fresh.notifications.send).toHaveBeenCalledWith(expect.objectContaining({ template: 'new-device-login' }));
  });

  it('asks for the usual second factor when the device did not verify the person', async () => {
    const { pipeline, issuer, challenges } = setup(required);
    const error = await failure(pipeline.complete(user, device, 'passkey'));
    expect(body(error)).toMatchObject({ errorCode: 'mfa_required' });
    expect(challenges.createSession).toHaveBeenCalledWith(expect.objectContaining({ firstFactor: 'passkey' }));
    expect(issuer.issue).not.toHaveBeenCalled();
  });

  it('trusts the device afterwards only when asked, like after a code', async () => {
    const trusting = setup({ ...required, rememberDays: 14 });
    await trusting.pipeline.complete(user, device, 'passkey', { satisfiesMfa: true, rememberDevice: true });
    expect(trusting.devices.recordLogin).toHaveBeenCalledWith('u1', device, { trustDays: 14 });
    const plain = setup({ ...required, rememberDays: 14 });
    await plain.pipeline.complete(user, device, 'passkey', { satisfiesMfa: true });
    expect(plain.devices.recordLogin).toHaveBeenCalledWith('u1', device, { trustDays: 0 });
  });
});

describe('LoginPipeline.finishMfaLogin', () => {
  const session = { firstFactor: 'password', ip: '10.9.9.9', userAgent: 'saved-ua', deviceIdHash: 'hash:dev-1' };

  it('records the verified method in the token and remembers the device when asked', async () => {
    const { pipeline, issuer, devices } = setup();
    await pipeline.finishMfaLogin('u1', session, 'totp', true, device);
    expect(issuer.issue).toHaveBeenCalledWith({ userId: 'u1', firstFactor: 'password', mfaMethod: 'totp', deviceIdHash: 'hash:dev-1', ip: '10.9.9.9', userAgent: 'saved-ua' });
    expect(devices.recordLogin).toHaveBeenCalledWith('u1', expect.objectContaining({ ip: '10.9.9.9', userAgent: 'saved-ua' }), { trustDays: 30 });
  });

  it('does not trust the device unless asked', async () => {
    const { pipeline, devices } = setup();
    await pipeline.finishMfaLogin('u1', session, 'sms', false, device);
    expect(devices.recordLogin).toHaveBeenCalledWith('u1', expect.anything(), { trustDays: 0 });
  });

  it('re-checks maintenance before issuing', async () => {
    const { pipeline, issuer } = setup({ maintenanceError: new ApiException(503, 'maintenance', 'Maintenance') });
    expect(body(await failure(pipeline.finishMfaLogin('u1', session, 'totp', false, device))).errorCode).toBe('maintenance');
    expect(issuer.issue).not.toHaveBeenCalled();
  });
});
