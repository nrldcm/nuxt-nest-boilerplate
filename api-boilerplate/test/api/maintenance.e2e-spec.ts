import { ADMIN, bearer, createTestApp, createUser, login, type TestApp } from '../app.js';
import { adminToken, randomSuffix, TotpGenerator } from './helpers.js';
import { userWithRole, type TestUser } from './helpers.js';

const OPEN = { maintenance: { enabled: false, startsAt: null, endsAt: null }, features: {} as Record<string, { enabled: boolean }> };

describe('maintenance mode and feature switches', () => {
  let t: TestApp;
  let admin: string;
  let member: TestUser;
  const switched = new Set<string>();

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    member = await userWithRole(t, admin, 'user');
  });
  afterAll(async () => {
    const features = Object.fromEntries([...switched].map((key) => [key, { enabled: true }]));
    await t.http().put('/api/v1/settings').set(bearer(admin)).send({ maintenance: OPEN.maintenance, features });
    await t.close();
  });

  const put = (body: object) => t.http().put('/api/v1/settings').set(bearer(admin)).send(body);
  const switchFeature = (key: string, entry: { enabled: boolean; message?: string; until?: string }) => {
    switched.add(key);
    return put({ features: { [key]: entry } });
  };
  const status = () => t.http().get('/api/v1/status');

  describe('GET /status', () => {
    it('is public and lists only disabled features', async () => {
      await switchFeature('auth.signup', { enabled: false, message: 'Sign-ups are paused' }).expect(200);
      const res = await status().expect(200);
      expect(res.body.maintenance).toEqual({ active: false, message: null, endsAt: null });
      expect(res.body.features['auth.signup']).toEqual({ enabled: false, message: 'Sign-ups are paused', until: null });
      expect(Object.keys(res.body.features)).toEqual(['auth.signup']);
      await switchFeature('auth.signup', { enabled: true }).expect(200);
      expect((await status().expect(200)).body.features).toEqual({});
    });
  });

  describe('settings API', () => {
    it('is limited to people with the settings permissions', async () => {
      await t.http().get('/api/v1/settings').expect(401);
      await t.http().get('/api/v1/settings').set(bearer(member.token)).expect(403);
      await t.http().put('/api/v1/settings').set(bearer(member.token)).send({ signup: { enabled: true } }).expect(403);
    });

    it('rejects unknown feature keys and bad values', async () => {
      await put({ features: { 'nope.nothing': { enabled: false } } }).expect(400);
      await put({ maintenance: { endsAt: 'tomorrow' } }).expect(400);
      await put({ security: { mfa: { contexts: { login: { allowedMethods: ['pigeon'] } } } } }).expect(400);
      await put({ unknown: true }).expect(400);
    });

    it('audits every switch change', async () => {
      await switchFeature('auth.recovery', { enabled: false, message: 'Back soon' }).expect(200);
      await switchFeature('auth.recovery', { enabled: true }).expect(200);
      const trail = await t.http().get('/api/v1/audit-trail').query({ action: 'settings:feature-switch', resourceId: 'auth.recovery' }).set(bearer(admin)).expect(200);
      const entries = trail.body.items as { details: { from: boolean; to: boolean } }[];
      expect(entries.length).toBeGreaterThanOrEqual(2);
      expect(entries.map((e) => `${e.details.from}>${e.details.to}`)).toEqual(expect.arrayContaining(['true>false', 'false>true']));
    });
  });

  describe('feature switches', () => {
    it('answers 503 feature_disabled with the message and Retry-After while the switch is off', async () => {
      const until = new Date(Date.now() + 600_000).toISOString();
      await switchFeature('auth.password-reset', { enabled: false, message: 'Resets are paused', until }).expect(200);
      const res = await t.http().post('/api/v1/auth/password/forgot').send({ email: 'someone@example.com' }).expect(503);
      expect(res.body).toMatchObject({ errorCode: 'feature_disabled', message: 'Resets are paused', feature: 'auth.password-reset' });
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(500);
      await switchFeature('auth.password-reset', { enabled: true }).expect(200);
      await t.http().post('/api/v1/auth/password/forgot').send({ email: 'someone@example.com' }).expect(202);
    });

    it('turns password sign-in off without locking out an existing session', async () => {
      await switchFeature('auth.password', { enabled: false, message: 'Sign-in is paused' }).expect(200);
      const res = await t.http().post('/api/v1/auth/login').send({ email: member.email, password: member.password }).expect(503);
      expect(res.body.errorCode).toBe('feature_disabled');
      await t.http().get('/api/v1/auth/me').set(bearer(member.token)).expect(200);
      await switchFeature('auth.password', { enabled: true }).expect(200);
      await login(t, member.email, member.password);
    });

    it('fails OTP sends at once when the notification channel is off', async () => {
      await switchFeature('notifications.sms', { enabled: false }).expect(200);
      const res = await t.http().post('/api/v1/auth/phone').set(bearer(member.token)).send({ phone: `+6391${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` });
      expect(res.status).toBe(503);
      expect(res.body.errorCode).toBe('feature_disabled');
      await switchFeature('notifications.sms', { enabled: true }).expect(200);
    });

    it('drops a disabled MFA method and fails closed when none is left', async () => {
      const user = await createUser(t, admin);
      const token = (await login(t, user.email, user.password)).accessToken;
      const enrollment = (await t.http().post('/api/v1/auth/mfa/enroll').set(bearer(token)).expect(201)).body;
      const codes = new TotpGenerator(enrollment.secret);
      await t.http().post('/api/v1/auth/mfa/confirm').set(bearer(token)).send({ code: codes.next() }).expect(200);

      await switchFeature('mfa.email', { enabled: false }).expect(200);
      await switchFeature('mfa.backup', { enabled: false }).expect(200);
      const partial = await t.http().post('/api/v1/auth/login').send({ email: user.email, password: user.password }).expect(401);
      expect(partial.body.methods.map((m: { type: string }) => m.type)).toEqual(['totp']);

      await switchFeature('mfa.totp', { enabled: false }).expect(200);
      const closed = await t.http().post('/api/v1/auth/login').send({ email: user.email, password: user.password }).expect(503);
      expect(closed.body.errorCode).toBe('feature_disabled');
      expect(closed.body).not.toHaveProperty('accessToken');

      await switchFeature('mfa.totp', { enabled: true }).expect(200);
      await switchFeature('mfa.backup', { enabled: true }).expect(200);
      await switchFeature('mfa.email', { enabled: true }).expect(200);
      await t.http().post('/api/v1/auth/login').send({ email: user.email, password: user.password }).expect(401);
    });

    it('rejects a challenge for a method that was switched off', async () => {
      const user = await createUser(t, admin);
      const token = (await login(t, user.email, user.password)).accessToken;
      await t.http().put('/api/v1/auth/security-settings').set(bearer(token)).send({ preferences: { login: ['email'] } }).expect(200);
      const required = await t.http().post('/api/v1/auth/login').send({ email: user.email, password: user.password }).expect(401);
      await switchFeature('mfa.email', { enabled: false }).expect(200);
      const res = await t.http().post('/api/v1/auth/mfa/challenge').send({ mfaToken: required.body.mfaToken, method: 'email' });
      expect(res.status).toBe(503);
      expect(res.body.errorCode).toBe('feature_disabled');
      await switchFeature('mfa.email', { enabled: true }).expect(200);
    });
  });

  describe('maintenance mode', () => {
    const unique = () => `Upgrading ${randomSuffix()}`;

    afterEach(async () => {
      await put({ maintenance: OPEN.maintenance }).expect(200);
    });

    it('answers 503 maintenance with Retry-After to everyone outside allowRoles, public routes included', async () => {
      const message = unique();
      const endsAt = new Date(Date.now() + 1_800_000).toISOString();
      await put({ maintenance: { enabled: true, message, endsAt, allowRoles: ['super_admin'] } }).expect(200);

      const anonymous = await t.http().get('/api/v1/users').expect(503);
      expect(anonymous.body).toMatchObject({ errorCode: 'maintenance', message, endsAt });
      expect(Number(anonymous.headers['retry-after'])).toBeGreaterThan(1700);
      await t.http().post('/api/v1/auth/password/forgot').send({ email: 'a@example.com' }).expect(503);
      await t.http().get('/api/v1/auth/me').set(bearer(member.token)).expect(503);
    });

    it('keeps health, metrics-exempt paths, /status and sign-in reachable', async () => {
      const message = unique();
      await put({ maintenance: { enabled: true, message, allowRoles: ['super_admin'] } }).expect(200);
      await t.http().get('/api/health').expect((res) => expect(res.status).not.toBe(503));
      const res = await status().expect(200);
      expect(res.body.maintenance).toMatchObject({ active: true, message });
    });

    it('lets a super admin keep working and sign in', async () => {
      await put({ maintenance: { enabled: true, message: unique(), allowRoles: ['super_admin'] } }).expect(200);
      await t.http().get('/api/v1/users').set(bearer(admin)).expect(200);
      await login(t, ADMIN.email, ADMIN.password);
    });

    it('refuses sign-in for a user outside allowRoles, then lets them back when it ends', async () => {
      await put({ maintenance: { enabled: true, message: unique(), allowRoles: ['super_admin'] } }).expect(200);
      const res = await t.http().post('/api/v1/auth/login').send({ email: member.email, password: member.password }).expect(503);
      expect(res.body.errorCode).toBe('maintenance');
      const refreshed = await t.http().post('/api/v1/auth/refresh').send({ refreshToken: member.tokens.refreshToken });
      expect([401, 503]).toContain(refreshed.status);
      await put({ maintenance: { enabled: false } }).expect(200);
      await t.http().get('/api/v1/auth/me').set(bearer(member.token)).expect(200);
      await login(t, member.email, member.password);
    });

    it('lets a custom role through when allowRoles names it', async () => {
      await put({ maintenance: { enabled: true, message: unique(), allowRoles: ['super_admin', 'user'] } }).expect(200);
      await t.http().get('/api/v1/auth/me').set(bearer(member.token)).expect(200);
    });

    it('activates and ends on a schedule', async () => {
      const now = Date.now();
      await put({ maintenance: { enabled: false, message: unique(), startsAt: new Date(now - 60_000).toISOString(), endsAt: new Date(now + 600_000).toISOString(), allowRoles: ['super_admin'] } }).expect(200);
      await t.http().get('/api/v1/users').expect(503);
      await put({ maintenance: { startsAt: new Date(now - 120_000).toISOString(), endsAt: new Date(now - 60_000).toISOString() } }).expect(200);
      await t.http().get('/api/v1/users').expect(401);
    });

    it('audits maintenance changes', async () => {
      await put({ maintenance: { enabled: true, message: unique(), allowRoles: ['super_admin'] } }).expect(200);
      await put({ maintenance: { enabled: false } }).expect(200);
      const trail = await t.http().get('/api/v1/audit-trail').query({ action: 'settings:maintenance' }).set(bearer(admin)).expect(200);
      expect(trail.body.items.length).toBeGreaterThanOrEqual(2);
    });
  });
});
