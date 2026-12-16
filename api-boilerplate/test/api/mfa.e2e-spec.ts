import { DataSource } from 'typeorm';
import { UserDeviceEntity } from '../../dist/auth/entities/user-security.entities.js';
import { UserEntity } from '../../dist/users/entities/user.entity.js';
import { bearer, createTestApp, createUser, login, type TestApp } from '../app.js';
import { adminToken, randomSuffix, TotpGenerator } from './helpers.js';
import { emailStepUp, mailsTo, stepUpWithCode, tokenFromLink, waitForMail } from './identity-helpers.js';

const POLICY = (sensitive: boolean, login = false) => ({
  security: {
    mfa: {
      contexts: { login: { required: login }, sensitive: { required: sensitive } },
      rememberDeviceDays: 30,
    },
  },
});

const randomPhone = () => `+6391${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

describe('multi-method MFA, step-up and devices', () => {
  let t: TestApp;
  let admin: string;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    await t.http().put('/api/v1/settings').set(bearer(admin)).send(POLICY(true)).expect(200);
  });
  afterAll(async () => {
    await t.http().put('/api/v1/settings').set(bearer(admin)).send(POLICY(false)).expect(200);
    await t.close();
  });

  const post = (path: string, token: string | null, body: object = {}, headers: Record<string, string> = {}) => {
    const request = t.http().post(`/api/v1${path}`).set(headers);
    return (token ? request.set(bearer(token)) : request).send(body);
  };
  const loginRaw = (email: string, password: string, headers: Record<string, string> = {}) => t.http().post('/api/v1/auth/login').set(headers).send({ email, password });

  async function enrollTotp(token: string) {
    const headers = await emailStepUp(t, token);
    const enrollment = (await post('/auth/mfa/enroll', token, {}, headers).expect(201)).body;
    const codes = new TotpGenerator(enrollment.secret);
    const confirmed = await post('/auth/mfa/confirm', token, { code: codes.next() }, headers).expect(200);
    return { codes, recoveryCodes: confirmed.body.recoveryCodes as string[] };
  }

  async function stepUp(token: string, method: string, code: () => Promise<string>) {
    const start = await post('/auth/step-up/start', token, { context: 'sensitive' }).expect(200);
    if (method === 'sms' || method === 'email') await post('/auth/step-up/challenge', token, { mfaToken: start.body.mfaToken, method }).expect(200);
    const verified = await post('/auth/step-up/verify', token, { mfaToken: start.body.mfaToken, method, code: await code() }).expect(200);
    return { 'X-Step-Up': verified.body.stepUpToken as string };
  }

  async function addPhone(token: string) {
    const headers = await emailStepUp(t, token);
    const phone = randomPhone();
    const since = new Date();
    await post('/auth/phone', token, { phone }, headers).expect(200);
    const mail = await waitForMail(t, phone, 'otp', since);
    await post('/auth/phone/verify', token, { code: String(mail.payload!.code) }).expect(200);
    return phone;
  }

  describe('first enrollment and step-up', () => {
    it('lets a user with only a verified email confirm a sensitive action with an email code', async () => {
      const user = await createUser(t, admin);
      const { accessToken } = await login(t, user.email, user.password);
      const change = { currentPassword: user.password, newPassword: 'Another-Passw0rd!77' };
      const blocked = await post('/auth/change-password', accessToken, change).expect(403);
      expect(blocked.body.errorCode).toBe('step_up_required');
      const since = new Date();
      const headers = await stepUp(accessToken, 'email', async () => String((await waitForMail(t, user.email, 'otp', since)).payload!.code));
      await post('/auth/change-password', accessToken, change, headers).expect(204);
    });

    it('refuses a sensitive action when the organization allows no method the user has', async () => {
      const user = await createUser(t, admin);
      const { accessToken } = await login(t, user.email, user.password);
      const sensitive = (allowedMethods: string[]) =>
        t.http().put('/api/v1/settings').set(bearer(admin)).send({ security: { mfa: { contexts: { sensitive: { required: true, allowedMethods } } } } }).expect(200);
      await sensitive(['totp']);
      try {
        const blocked = await post('/auth/change-password', accessToken, { currentPassword: user.password, newPassword: 'Another-Passw0rd!77' }).expect(403);
        expect(blocked.body.errorCode).toBe('mfa_method_unavailable');
      } finally {
        await sensitive(['sms', 'email', 'totp', 'backup', 'approve', 'passkey', 'inapp']);
      }
    });

    it('does not let guesses sent at the same moment outrun the lock', async () => {
      const user = await createUser(t, admin);
      const { accessToken } = await login(t, user.email, user.password);
      await enrollTotp(accessToken);
      const tokens: string[] = [];
      for (let i = 0; i < 7; i++) tokens.push((await loginRaw(user.email, user.password).expect(401)).body.mfaToken as string);
      // Only the newest five sign-ins stay open.
      await post('/auth/mfa/verify', null, { mfaToken: tokens[0], method: 'totp', code: '000000' }).expect(401);

      const answers = await Promise.all(tokens.flatMap((mfaToken) => [1, 2, 3, 4, 5].map((n) => post('/auth/mfa/verify', null, { mfaToken, method: 'totp', code: String(n).repeat(6) }))));
      expect(answers.every((res) => res.status === 401 || res.status === 429)).toBe(true);
      const trail = await t.http().get('/api/v1/audit-trail').query({ actorId: user.id, action: 'auth:login', limit: 100 }).set(bearer(admin)).expect(200);
      const checked = (trail.body.items as { details: { reason?: string } }[]).filter((entry) => entry.details?.reason === 'mfa-invalid');
      expect(checked.length).toBeLessThanOrEqual(5);
      const locked = await loginRaw(user.email, user.password);
      expect(locked.body.mfaToken).toBeUndefined();
    });

    it('asks for an email code before the first authenticator, then requires the authenticator', async () => {
      const user = await createUser(t, admin);
      const { accessToken } = await login(t, user.email, user.password);

      const { codes } = await enrollTotp(accessToken);
      const needed = await post('/auth/change-password', accessToken, { currentPassword: user.password, newPassword: 'Another-Passw0rd!77' }).expect(403);
      expect(needed.body.errorCode).toBe('step_up_required');

      const headers = await stepUp(accessToken, 'totp', async () => codes.next());
      await post('/auth/change-password', accessToken, { currentPassword: user.password, newPassword: 'Another-Passw0rd!77' }, headers).expect(204);
    });

    it('binds the step-up token to the session', async () => {
      const user = await createUser(t, admin);
      const first = await login(t, user.email, user.password);
      const { codes, recoveryCodes } = await enrollTotp(first.accessToken);
      const headers = await stepUp(first.accessToken, 'totp', async () => codes.next());

      const garbage = await post('/auth/mfa/recovery-codes', first.accessToken, {}, { 'X-Step-Up': 'not-a-token' }).expect(403);
      expect(garbage.body.errorCode).toBe('step_up_required');

      const secondLogin = await loginRaw(user.email, user.password).expect(401);
      const second = (await post('/auth/mfa/verify', null, { mfaToken: secondLogin.body.mfaToken, method: 'backup', code: recoveryCodes[0] }).expect(200)).body.accessToken as string;
      await post('/auth/mfa/recovery-codes', second, {}, headers).expect(403);

      await post('/auth/mfa/recovery-codes', first.accessToken, {}, headers).expect(200);
    });

    it('does not let another user use an mfaToken from a step-up', async () => {
      const a = await createUser(t, admin);
      const b = await createUser(t, admin);
      const ta = (await login(t, a.email, a.password)).accessToken;
      const tb = (await login(t, b.email, b.password)).accessToken;
      const { codes } = await enrollTotp(ta);
      await enrollTotp(tb);
      const start = await post('/auth/step-up/start', ta, { context: 'sensitive' }).expect(200);
      await post('/auth/step-up/verify', tb, { mfaToken: start.body.mfaToken, method: 'totp', code: codes.next() }).expect(401);
    });

    it('protects deleting and resetting the password of a user', async () => {
      const victim = await createUser(t, admin);
      const blocked = await t.http().delete(`/api/v1/users/${victim.id}`).set(bearer(admin));
      expect(blocked.status).toBe(403);
      expect(['step_up_required', 'mfa_method_unavailable']).toContain(blocked.body.errorCode);
      const reset = await t.http().post(`/api/v1/users/${victim.id}/reset-password`).set(bearer(admin)).send({ newPassword: 'Admin-Set-Passw0rd!5' });
      expect(reset.status).toBe(403);
    });
  });

  describe('SMS and email codes', () => {
    it('adds a phone with a code, then offers sms at login and accepts the code once', async () => {
      const user = await createUser(t, admin);
      const token = (await login(t, user.email, user.password)).accessToken;
      const phone = await addPhone(token);

      const required = await loginRaw(user.email, user.password).expect(401);
      expect(required.body.errorCode).toBe('mfa_required');
      expect(required.body.methods).toEqual([
        { type: 'sms', target: expect.stringContaining('•') },
        { type: 'email', target: expect.stringContaining('•') },
      ]);
      expect(JSON.stringify(required.body)).not.toContain(phone);

      const since = new Date();
      await post('/auth/mfa/challenge', null, { mfaToken: required.body.mfaToken, method: 'sms' }).expect(200);
      const code = String((await waitForMail(t, phone, 'otp', since)).payload!.code);

      const cooldown = await post('/auth/mfa/challenge', null, { mfaToken: required.body.mfaToken, method: 'sms' }).expect(429);
      expect(cooldown.body.errorCode).toBe('otp_cooldown');
      expect(Number(cooldown.headers['retry-after'])).toBeGreaterThan(0);

      const wrong = code === '000000' ? '111111' : '000000';
      await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'sms', code: wrong }).expect(401);
      const done = await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'sms', code }).expect(200);
      expect(done.body.accessToken).toEqual(expect.any(String));
      const me = await t.http().get('/api/v1/auth/me').set(bearer(done.body.accessToken)).expect(200);
      expect(me.body.mfaVerified).toBe(true);
      await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'sms', code }).expect(401);
    });

    it('ends the session after five wrong codes', async () => {
      const user = await createUser(t, admin);
      const token = (await login(t, user.email, user.password)).accessToken;
      await addPhone(token);
      const required = await loginRaw(user.email, user.password).expect(401);
      for (let i = 0; i < 5; i++) await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'sms', code: '000000' }).expect(401);
      const stuck = await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'sms', code: '000000' });
      expect(stuck.status).toBe(401);
    });

    it('rejects a phone number that sms cannot reach, and a malformed one', async () => {
      const user = await createUser(t, admin);
      const token = (await login(t, user.email, user.password)).accessToken;
      const headers = await emailStepUp(t, token);
      await post('/auth/phone', token, { phone: '+14155552671' }, headers).expect(400);
      await post('/auth/phone', token, { phone: 'nope' }, headers).expect(400);
    });

    it('does not reveal that a phone number is already taken', async () => {
      const first = await createUser(t, admin);
      const second = await createUser(t, admin);
      const firstToken = (await login(t, first.email, first.password)).accessToken;
      const phone = await addPhone(firstToken);
      const secondToken = (await login(t, second.email, second.password)).accessToken;
      const check = await emailStepUp(t, secondToken);
      const since = new Date();
      await post('/auth/phone', secondToken, { phone }, check).expect(200);
      const code = String((await waitForMail(t, phone, 'otp', since)).payload!.code);
      const res = await post('/auth/phone/verify', secondToken, { code });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).not.toMatch(/already|taken|exists|registered/i);
    });

    it('treats email as a method only after the user opts in, and then asks for a code at login', async () => {
      const user = await createUser(t, admin);
      const token = (await login(t, user.email, user.password)).accessToken;
      await t.http().post('/api/v1/auth/login').send({ email: user.email, password: user.password }).expect(200);

      const settings = await t.http().get('/api/v1/auth/security-settings').set(bearer(token)).expect(200);
      expect(settings.body.enrolled.email).toBe(false);
      expect(settings.body.available.email).toBe(true);

      await t.http().put('/api/v1/auth/security-settings').set(bearer(token)).send({ preferences: { login: ['email'] } }).expect(200);
      const chosen = await t.http().get('/api/v1/auth/security-settings').set(bearer(token)).expect(200);
      expect(chosen.body.ownOrder).toEqual({ login: true, sensitive: false });

      const required = await loginRaw(user.email, user.password).expect(401);
      expect(required.body.methods.map((m: { type: string }) => m.type)).toEqual(['email']);

      const since = new Date();
      await post('/auth/mfa/challenge', null, { mfaToken: required.body.mfaToken, method: 'email' }).expect(200);
      const code = String((await waitForMail(t, user.email, 'otp', since)).payload!.code);
      await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'email', code }).expect(200);
    });

    it('refuses a method the user does not have or the organization does not allow', async () => {
      const user = await createUser(t, admin);
      const token = (await login(t, user.email, user.password)).accessToken;
      await t.http().put('/api/v1/auth/security-settings').set(bearer(token)).send({ preferences: { login: ['sms'] } }).expect(400);
      await t.http().put('/api/v1/auth/security-settings').set(bearer(token)).send({}).expect(400);
    });
  });

  describe('backup codes', () => {
    it('are offered with an authenticator and work once', async () => {
      const user = await createUser(t, admin);
      const token = (await login(t, user.email, user.password)).accessToken;
      const { recoveryCodes } = await enrollTotp(token);
      const required = await loginRaw(user.email, user.password).expect(401);
      expect(required.body.methods.map((m: { type: string }) => m.type)).toEqual(expect.arrayContaining(['totp', 'backup']));
      await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'backup', code: recoveryCodes[0] }).expect(200);
      const again = await loginRaw(user.email, user.password).expect(401);
      await post('/auth/mfa/verify', null, { mfaToken: again.body.mfaToken, method: 'backup', code: recoveryCodes[0] }).expect(401);
    });
  });

  describe('lockout', () => {
    it('counts wrong second-factor codes toward the account lockout', async () => {
      const user = await createUser(t, admin);
      const token = (await login(t, user.email, user.password)).accessToken;
      const { codes } = await enrollTotp(token);
      const required = await loginRaw(user.email, user.password).expect(401);
      for (let i = 0; i < 3; i++) {
        await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'totp', code: codes.wrong() }).expect(401);
      }
      const locked = await loginRaw(user.email, user.password).expect(401);
      expect(locked.body.errorCode).not.toBe('mfa_required');
      await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'totp', code: codes.next() }).expect(401);
    });
  });

  describe('devices', () => {
    it('alerts on a new device once, remembers a trusted device and revokes it', async () => {
      const user = await createUser(t, admin);
      const token = (await login(t, user.email, user.password)).accessToken;
      const { codes } = await enrollTotp(token);
      const deviceId = `device-${randomSuffix()}`;
      const headers = { 'X-Device-Id': deviceId, 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0 Safari/537.36' };
      const since = new Date();

      const required = await loginRaw(user.email, user.password, headers).expect(401);
      const done = await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'totp', code: codes.next(), rememberDevice: true }, headers).expect(200);
      await waitForMail(t, user.email, 'new-device-login', since);

      const list = await t.http().get('/api/v1/auth/devices').set(bearer(done.body.accessToken)).set(headers).expect(200);
      const current = list.body.find((d: { current: boolean }) => d.current);
      expect(current).toMatchObject({ trusted: true });
      expect(JSON.stringify(list.body)).not.toContain(deviceId);
      const rows = await t.app.get(DataSource).getRepository(UserDeviceEntity).find({ where: { userId: user.id } });
      expect(rows.every((r) => !JSON.stringify(r).includes(deviceId))).toBe(true);

      const trusted = await loginRaw(user.email, user.password, headers).expect(200);
      expect(trusted.body.accessToken).toEqual(expect.any(String));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await mailsTo(t, user.email, 'new-device-login', since)).toHaveLength(1);

      const elsewhere = { 'X-Device-Id': `device-${randomSuffix()}` };
      const challenge = await loginRaw(user.email, user.password, elsewhere).expect(401);
      const other = await post('/auth/mfa/verify', null, { mfaToken: challenge.body.mfaToken, method: 'totp', code: codes.next() }, elsewhere).expect(200);

      await t.http().delete(`/api/v1/auth/devices/${current.id}`).set(bearer(done.body.accessToken)).expect(204);
      await loginRaw(user.email, user.password, headers).expect(401);
      const ended = await t.http().get('/api/v1/auth/me').set(bearer(done.body.accessToken)).expect(401);
      expect(ended.body.errorCode).toBe('session_terminated');
      await t.http().get('/api/v1/auth/me').set(bearer(other.body.accessToken)).expect(200);
      await t.http().delete(`/api/v1/auth/devices/${current.id}`).set(bearer(other.body.accessToken)).expect(404);
    });

    it('asks for a code again once trust is taken away or the password changes', async () => {
      const user = await createUser(t, admin);
      const { codes } = await enrollTotp((await login(t, user.email, user.password)).accessToken);
      const headers = { 'X-Device-Id': `device-${randomSuffix()}` };
      const required = await loginRaw(user.email, user.password, headers).expect(401);
      expect(required.body.rememberDeviceDays).toBe(30);
      expect((await loginRaw(user.email, user.password).expect(401)).body.rememberDeviceDays).toBe(0);
      const done = await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'totp', code: codes.next(), rememberDevice: true }, headers).expect(200);
      const trusted = await loginRaw(user.email, user.password, headers).expect(200);

      const list = await t.http().get('/api/v1/auth/devices').set(bearer(trusted.body.accessToken)).set(headers).expect(200);
      const current = list.body.find((d: { current: boolean }) => d.current);
      await t.http().delete(`/api/v1/auth/devices/${current.id}/trust`).set(bearer(trusted.body.accessToken)).expect(204);
      await t.http().get('/api/v1/auth/me').set(bearer(done.body.accessToken)).expect(200);
      await loginRaw(user.email, user.password, headers).expect(401);

      await t.app.get(DataSource).getRepository(UserDeviceEntity).update({ id: current.id }, { trustedUntil: new Date(Date.now() + 86_400_000) });
      await loginRaw(user.email, user.password, headers).expect(200);
      await t.http().post('/api/v1/auth/logout-all').set(bearer(trusted.body.accessToken)).expect(204);
      await loginRaw(user.email, user.password, headers).expect(401);
    });

    it('refuses a blocked device, also with the right password, until it is unblocked', async () => {
      const user = await createUser(t, admin);
      const mine = { 'X-Device-Id': `device-${randomSuffix()}` };
      const stolen = { 'X-Device-Id': `device-${randomSuffix()}`, 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile Safari/537.36' };
      const token = (await loginRaw(user.email, user.password, mine).expect(200)).body.accessToken;
      const theirs = (await loginRaw(user.email, user.password, stolen).expect(200)).body.accessToken;

      const list = await t.http().get('/api/v1/auth/devices').set(bearer(token)).set(mine).expect(200);
      const current = list.body.find((d: { current: boolean }) => d.current);
      const other = list.body.find((d: { os: string }) => d.os === 'Android');
      expect(other).toMatchObject({ browser: 'Chrome', deviceType: 'mobile', blocked: false, location: { label: 'Local network' } });

      await t.http().post(`/api/v1/auth/devices/${current.id}/block`).set(bearer(token)).set(mine).expect(409);
      await t.http().post(`/api/v1/auth/devices/${other.id}/block`).set(bearer(token)).set(mine).expect(204);
      await t.http().get('/api/v1/auth/me').set(bearer(theirs)).expect(401);
      expect((await loginRaw(user.email, user.password, stolen).expect(403)).body.errorCode).toBe('device_blocked');
      expect((await loginRaw(user.email, 'wrong-password', stolen).expect(401)).body.errorCode).not.toBe('device_blocked');
      await loginRaw(user.email, user.password, mine).expect(200);
      await t.http().delete(`/api/v1/auth/devices/${other.id}`).set(bearer(token)).expect(409);

      await t.app.get(DataSource).getRepository(UserDeviceEntity).update({ id: other.id }, { blockedAt: null });
      await loginRaw(user.email, user.password, stolen).expect(200);
    });

    it('cannot revoke another user\'s device', async () => {
      const a = await createUser(t, admin);
      const b = await createUser(t, admin);
      const headers = { 'X-Device-Id': `device-${randomSuffix()}` };
      const ta = await t.http().post('/api/v1/auth/login').set(headers).send({ email: a.email, password: a.password }).expect(200);
      const list = await t.http().get('/api/v1/auth/devices').set(bearer(ta.body.accessToken)).expect(200);
      const tb = (await login(t, b.email, b.password)).accessToken;
      await t.http().delete(`/api/v1/auth/devices/${list.body[0].id}`).set(bearer(tb)).expect(404);
    });

    it('lets a user turn new-device alerts off when the organization allows it', async () => {
      const user = await createUser(t, admin);
      const token = (await login(t, user.email, user.password)).accessToken;
      await t.http().put('/api/v1/auth/security-settings').set(bearer(token)).send({ newDeviceAlerts: false }).expect(200);
      const since = new Date();
      await t.http().post('/api/v1/auth/login').set({ 'X-Device-Id': `device-${randomSuffix()}` }).send({ email: user.email, password: user.password }).expect(200);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(await mailsTo(t, user.email, 'new-device-login', since)).toHaveLength(0);
    });
  });

  describe('email verification', () => {
    it('sends a link token that works once and replaces older ones', async () => {
      const user = await createUser(t, admin);
      const token = (await login(t, user.email, user.password)).accessToken;
      await t.app.get(DataSource).getRepository(UserEntity).update({ id: user.id }, { emailVerifiedAt: null });

      const first = new Date();
      await post('/auth/email/resend-verification', token).expect(204);
      const older = tokenFromLink(await waitForMail(t, user.email, 'verify-email', first));
      const second = new Date();
      await post('/auth/email/resend-verification', token).expect(204);
      const newer = tokenFromLink(await waitForMail(t, user.email, 'verify-email', second));
      expect(newer).not.toBe(older);

      await post('/auth/email/verify', null, { token: older }).expect(400);
      await post('/auth/email/verify', null, { token: newer }).expect(204);
      await post('/auth/email/verify', null, { token: newer }).expect(400);
      const row = await t.app.get(DataSource).getRepository(UserEntity).findOneByOrFail({ id: user.id });
      expect(row.emailVerifiedAt).toBeInstanceOf(Date);
    });

    it('limits resends and rejects garbage tokens', async () => {
      const user = await createUser(t, admin);
      const token = (await login(t, user.email, user.password)).accessToken;
      await t.app.get(DataSource).getRepository(UserEntity).update({ id: user.id }, { emailVerifiedAt: null });
      await post('/auth/email/verify', null, { token: 'x'.repeat(43) }).expect(400);
      await post('/auth/email/verify', null, { token: 'short' }).expect(400);
      for (let i = 0; i < 3; i++) await post('/auth/email/resend-verification', token).expect(204);
      await post('/auth/email/resend-verification', token).expect(429);
    });
  });
});
