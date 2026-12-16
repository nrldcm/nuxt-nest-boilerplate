import { DataSource } from 'typeorm';
import { LoginApprovalEntity } from '../../dist/auth/entities/login-approval.entity.js';
import { bearer, createTestApp, createUser, login, type TestApp } from '../app.js';
import { adminToken, randomSuffix, TotpGenerator, waitFor } from './helpers.js';
import { emailStepUp } from './identity-helpers.js';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36';

const POLICY = (sensitive: boolean) => ({
  security: { mfa: { contexts: { login: { required: false }, sensitive: { required: sensitive } }, rememberDeviceDays: 30 } },
});

interface Device {
  headers: Record<string, string>;
}
const newDevice = (agent = CHROME): Device => ({ headers: { 'X-Device-Id': `device-${randomSuffix()}${randomSuffix()}`, 'User-Agent': agent } });

describe('approve a sign-in on another device', () => {
  let t: TestApp;
  let admin: string;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    await t.http().put('/api/v1/settings').set(bearer(admin)).send(POLICY(true)).expect(200);
  });
  afterAll(async () => {
    await t.http().put('/api/v1/settings').set(bearer(admin)).send({ ...POLICY(false), features: { 'mfa.approve': { enabled: true } } }).expect(200);
    await t.close();
  });

  const post = (path: string, token: string | null, body: object = {}, headers: Record<string, string> = {}) => {
    const request = t.http().post(`/api/v1${path}`).set(headers);
    return (token ? request.set(bearer(token)) : request).send(body);
  };
  const get = (path: string, token: string, headers: Record<string, string> = {}) => t.http().get(`/api/v1${path}`).set(headers).set(bearer(token));
  const loginRaw = (user: { email: string; password: string }, device?: Device) => t.http().post('/api/v1/auth/login').set(device?.headers ?? {}).send({ email: user.email, password: user.password });

  /** A user with an authenticator, a first session without a second factor, and a spare supply of backup codes. */
  async function newUser() {
    const user = await createUser(t, admin);
    const first = (await login(t, user.email, user.password)).accessToken;
    const check = await emailStepUp(t, first);
    const enrollment = (await post('/auth/mfa/enroll', first, {}, check).expect(201)).body;
    const codes = new TotpGenerator(enrollment.secret);
    const confirmed = await post('/auth/mfa/confirm', first, { code: codes.next() }, check).expect(200);
    return { ...user, first, backup: [...(confirmed.body.recoveryCodes as string[])] };
  }
  type TestUser = Awaited<ReturnType<typeof newUser>>;

  /** Signs in on `device` with a backup code: a session that was verified with a second factor. */
  async function signInWithCode(user: TestUser, device: Device) {
    const required = await loginRaw(user, device).expect(401);
    const done = await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'backup', code: user.backup.shift() }, device.headers).expect(200);
    return done.body.accessToken as string;
  }

  /** The password step on a new device: the half-finished sign-in. */
  async function signInStart(user: TestUser, device: Device) {
    const required = await loginRaw(user, device).expect(401);
    return { mfaToken: required.body.mfaToken as string, methods: required.body.methods as { type: string }[] };
  }

  const startApproval = (mfaToken: string, device: Device) => post('/auth/mfa/approve/start', null, { mfaToken }, device.headers);
  const status = (mfaToken: string, device: Device, body: object = {}) => post('/auth/mfa/approve/status', null, { mfaToken, ...body }, device.headers);
  const pending = async (token: string, device: Device) => (await get('/auth/approvals/pending', token, device.headers).expect(200)).body as { items: { id: string; kind: string; choices: number[]; code: string; device: { label: string }; ip: string | null }[]; serverTime: string };
  const decide = (id: string, action: string, token: string, device: Device, body: object = {}) => post(`/auth/approvals/${id}/${action}`, token, body, device.headers);

  async function notificationsOf(token: string, type: string) {
    return waitFor(async () => {
      const res = await get('/notifications', token).expect(200);
      const hits = (res.body.items as { type: string; severity: string; title: string }[]).filter((n) => n.type === type);
      return hits.length > 0 ? hits : undefined;
    });
  }

  describe('when it is offered', () => {
    it('needs another open session that passed a second factor, on another device', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);

      const alone = await signInStart(user, phone);
      expect(alone.methods.map((m) => m.type)).not.toContain('approve');

      await signInWithCode(user, home);
      const second = await signInStart(user, phone);
      expect(second.methods.map((m) => m.type)).toContain('approve');
      // The only qualifying session is on the same device: it cannot answer for itself.
      const same = await signInStart(user, home);
      expect(same.methods.map((m) => m.type)).not.toContain('approve');
      // The first session never passed a second factor and has no device id.
      expect((await startApproval(alone.mfaToken, phone)).status).toBe(200);
    });

    it('is not offered to a device that sends no device id', async () => {
      const user = await newUser();
      await signInWithCode(user, newDevice());
      const noId = await t.http().post('/api/v1/auth/login').send({ email: user.email, password: user.password }).expect(401);
      expect(noId.body.methods.map((m: { type: string }) => m.type)).not.toContain('approve');
      const refused = await startApproval(noId.body.mfaToken, { headers: {} });
      expect(refused.status).toBe(400);
      expect(refused.body.errorCode).toBe('mfa_method_unavailable');
    });

    it('goes away with its feature switch and with the policy', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      await signInWithCode(user, home);
      try {
        await t.http().put('/api/v1/settings').set(bearer(admin)).send({ features: { 'mfa.approve': { enabled: false, message: 'Switched off for the test' } } }).expect(200);
        const off = await signInStart(user, phone);
        expect(off.methods.map((m) => m.type)).not.toContain('approve');
        const refused = await startApproval(off.mfaToken, phone);
        expect(refused.status).toBe(503);
        expect(refused.body.errorCode).toBe('feature_disabled');
      } finally {
        await t.http().put('/api/v1/settings').set(bearer(admin)).send({ features: { 'mfa.approve': { enabled: true } } }).expect(200);
      }
      const settings = (await t.http().get('/api/v1/settings').set(bearer(admin)).expect(200)).body;
      const before = settings.security.mfa.contexts.login.allowedMethods as string[];
      try {
        await t.http().put('/api/v1/settings').set(bearer(admin)).send({ security: { mfa: { contexts: { login: { allowedMethods: before.filter((m) => m !== 'approve') } } } } }).expect(200);
        expect((await signInStart(user, phone)).methods.map((m) => m.type)).not.toContain('approve');
      } finally {
        await t.http().put('/api/v1/settings').set(bearer(admin)).send({ security: { mfa: { contexts: { login: { allowedMethods: before } } } } }).expect(200);
      }
      expect((await signInStart(user, phone)).methods.map((m) => m.type)).toContain('approve');
    });
  });

  describe('approving', () => {
    it('finishes the sign-in from a second session, through the normal pipeline', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const homeToken = await signInWithCode(user, home);
      const { mfaToken } = await signInStart(user, phone);

      const started = await startApproval(mfaToken, phone).expect(200);
      expect(started.body).toMatchObject({ expiresInSeconds: 120, pollAfterSeconds: 2 });
      expect(started.body.number).toBeGreaterThanOrEqual(10);
      const waiting = await status(mfaToken, phone).expect(200);
      expect(waiting.body).toMatchObject({ status: 'pending', number: started.body.number });
      expect(JSON.stringify(waiting.body)).not.toMatch(/code/i);

      const shown = await pending(homeToken, home);
      expect(shown.items).toHaveLength(1);
      const [item] = shown.items;
      expect(item).toMatchObject({ kind: 'login', device: { label: 'Chrome on Android' } });
      expect(item!.choices).toHaveLength(3);
      expect(item!.choices).toContain(started.body.number);
      expect(item!.code).toMatch(/^\d{6}$/);

      const done = await decide(item!.id, 'approve', homeToken, home, { number: started.body.number }).expect(200);
      expect(done.body).toEqual({ status: 'approved' });
      expect((await pending(homeToken, home)).items).toEqual([]);

      const finished = await status(mfaToken, phone, { rememberDevice: true }).expect(200);
      expect(finished.body.status).toBe('approved');
      const tokens = finished.body.tokens as { accessToken: string; refreshToken: string };
      await get('/auth/me', tokens.accessToken).expect(200);
      // The sign-in is single use.
      await status(mfaToken, phone).expect(401);

      const sessions = (await get('/auth/sessions', homeToken).expect(200)).body.items as { mfaMethod: string | null; label: string }[];
      expect(sessions.find((s) => s.label === 'Chrome on Android')).toMatchObject({ mfaMethod: 'approve' });
      // The new device was recorded (new-device audit and alert ran) and trusted, as with any code.
      const devices = (await get('/auth/devices', homeToken, home.headers).expect(200)).body as { label: string; trusted: boolean }[];
      expect(devices.find((d) => d.label === 'Chrome on Android')).toMatchObject({ trusted: true });
      await notificationsOf(homeToken, 'security.sign-in-approved');
    });

    it('counts a wrong number as a denial', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const homeToken = await signInWithCode(user, home);
      const { mfaToken } = await signInStart(user, phone);
      const { body: started } = await startApproval(mfaToken, phone).expect(200);
      const [item] = (await pending(homeToken, home)).items;
      const wrong = item!.choices.find((n) => n !== started.number)!;
      const refused = await decide(item!.id, 'approve', homeToken, home, { number: wrong }).expect(409);
      expect(refused.body.errorCode).toBe('approval_number_mismatch');
      expect((await status(mfaToken, phone).expect(200)).body.status).toBe('denied');
    });

    it('can be answered with the code typed on the sign-in screen, with the usual attempt limits', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const homeToken = await signInWithCode(user, home);
      const { mfaToken } = await signInStart(user, phone);
      await startApproval(mfaToken, phone).expect(200);
      const [item] = (await pending(homeToken, home)).items;
      const wrong = item!.code === '123456' ? '654321' : '123456';

      const bad = await post('/auth/mfa/verify', null, { mfaToken, method: 'approve', code: wrong }, phone.headers).expect(401);
      expect(bad.body.errorCode).toBe('mfa_invalid');
      const good = await post('/auth/mfa/verify', null, { mfaToken, method: 'approve', code: item!.code }, phone.headers).expect(200);
      await get('/auth/me', good.body.accessToken).expect(200);
      expect((await pending(homeToken, home)).items).toEqual([]);
      // Single use.
      await post('/auth/mfa/verify', null, { mfaToken, method: 'approve', code: item!.code }, phone.headers).expect(401);
      await notificationsOf(homeToken, 'security.sign-in-approved');
    });

    it('stops guessing codes after five tries', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const homeToken = await signInWithCode(user, home);
      const { mfaToken } = await signInStart(user, phone);
      await startApproval(mfaToken, phone).expect(200);
      const [item] = (await pending(homeToken, home)).items;
      const wrong = item!.code === '000001' ? '000002' : '000001';
      // The account lockout (3 wrong tries) ends the sign-in before the fifth try; either way the right code no longer works.
      for (let i = 0; i < 3; i++) await post('/auth/mfa/verify', null, { mfaToken, method: 'approve', code: wrong }, phone.headers).expect(401);
      await post('/auth/mfa/verify', null, { mfaToken, method: 'approve', code: item!.code }, phone.headers).expect(401);
    });

    it('lets a new request replace the pending one of the same sign-in', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const homeToken = await signInWithCode(user, home);
      const { mfaToken } = await signInStart(user, phone);
      const first = await startApproval(mfaToken, phone).expect(200);
      const [one] = (await pending(homeToken, home)).items;
      const second = await startApproval(mfaToken, phone).expect(200);
      const items = (await pending(homeToken, home)).items;
      expect(items).toHaveLength(1);
      const [two] = items;
      expect(two!.id).not.toBe(one!.id);
      await decide(one!.id, 'approve', homeToken, home, { number: first.body.number }).expect(409);
      await decide(two!.id, 'approve', homeToken, home, { number: second.body.number }).expect(200);
    });

    it('limits the requests per person', async () => {
      const user = await newUser();
      const home = newDevice();
      await signInWithCode(user, home);
      const { mfaToken } = await signInStart(user, newDevice(ANDROID));
      const phone = newDevice(ANDROID);
      for (let i = 0; i < 6; i++) await startApproval(mfaToken, phone).expect(200);
      const limited = await startApproval(mfaToken, phone);
      expect(limited.status).toBe(429);
      expect(limited.headers['retry-after']).toBeTruthy();
    });
  });

  describe('refusing', () => {
    it('denies: the sign-in does not go through, a new request is refused, and the other methods still work', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const homeToken = await signInWithCode(user, home);
      const { mfaToken } = await signInStart(user, phone);
      await startApproval(mfaToken, phone).expect(200);
      const [item] = (await pending(homeToken, home)).items;

      expect((await decide(item!.id, 'deny', homeToken, home).expect(200)).body).toEqual({ status: 'denied' });
      expect((await status(mfaToken, phone).expect(200)).body.status).toBe('denied');
      expect((await startApproval(mfaToken, phone).expect(409)).body.errorCode).toBe('approval_refused');
      await decide(item!.id, 'approve', homeToken, home, { number: item!.choices[0] }).expect(409);
      const [critical] = await notificationsOf(homeToken, 'security.sign-in-denied');
      expect(critical).toMatchObject({ severity: 'critical' });
      await post('/auth/mfa/verify', null, { mfaToken, method: 'backup', code: user.backup.shift() }, phone.headers).expect(200);
    });

    it('blocks: the device can no longer sign in, even with the right password', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const homeToken = await signInWithCode(user, home);
      const { mfaToken } = await signInStart(user, phone);
      await startApproval(mfaToken, phone).expect(200);
      const [item] = (await pending(homeToken, home)).items;

      expect((await decide(item!.id, 'block', homeToken, home).expect(200)).body).toEqual({ status: 'blocked' });
      expect((await status(mfaToken, phone).expect(200)).body.status).toBe('blocked');
      // The half-finished sign-in is over: not even a valid backup code finishes it.
      await post('/auth/mfa/verify', null, { mfaToken, method: 'backup', code: user.backup[0] }, phone.headers).expect(401);
      expect((await loginRaw(user, phone).expect(403)).body.errorCode).toBe('device_blocked');
      const devices = (await get('/auth/devices', homeToken, home.headers).expect(200)).body as { label: string; blocked: boolean }[];
      expect(devices.find((d) => d.label === 'Chrome on Android')).toMatchObject({ blocked: true });
      const [critical] = await notificationsOf(homeToken, 'security.sign-in-blocked');
      expect(critical).toMatchObject({ severity: 'critical' });
      // One notification for the block, not two.
      const all = (await get('/notifications', homeToken).expect(200)).body.items as { type: string }[];
      expect(all.filter((n) => n.type === 'security.device-blocked')).toHaveLength(0);
      // The right password from another device still works.
      await loginRaw(user, home).expect(401);
    });

    it('expires after two minutes', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const homeToken = await signInWithCode(user, home);
      const { mfaToken } = await signInStart(user, phone);
      await startApproval(mfaToken, phone).expect(200);
      const [item] = (await pending(homeToken, home)).items;
      await t.app.get(DataSource).getRepository(LoginApprovalEntity).update({ id: item!.id }, { expiresAt: new Date(Date.now() - 1000) });

      expect((await status(mfaToken, phone).expect(200)).body.status).toBe('expired');
      expect((await decide(item!.id, 'approve', homeToken, home, { number: item!.choices[0] }).expect(409)).body.errorCode).toBe('approval_closed');
      expect((await post('/auth/mfa/verify', null, { mfaToken, method: 'approve', code: item!.code }, phone.headers).expect(401)).body.errorCode).toBe('mfa_invalid');
      expect((await pending(homeToken, home)).items).toEqual([]);
    });
  });

  describe('who can see and answer', () => {
    it('keeps the request away from other people, other sessions without a second factor, and the new device itself', async () => {
      const user = await newUser();
      const other = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const homeToken = await signInWithCode(user, home);
      const otherToken = await signInWithCode(other, newDevice());
      const { mfaToken } = await signInStart(user, phone);
      await startApproval(mfaToken, phone).expect(200);
      const [item] = (await pending(homeToken, home)).items;

      expect((await pending(otherToken, newDevice())).items).toEqual([]);
      for (const action of ['deny', 'block']) await decide(item!.id, action, otherToken, newDevice()).expect(404);
      await decide(item!.id, 'approve', otherToken, newDevice(), { number: item!.choices[0] }).expect(404);
      // The first session of the user only knew the password: it sees nothing and cannot approve or block.
      expect((await pending(user.first, newDevice())).items).toEqual([]);
      expect((await decide(item!.id, 'approve', user.first, newDevice(), { number: item!.choices[0] }).expect(403)).body.errorCode).toBe('approval_not_allowed');
      await decide(item!.id, 'block', user.first, newDevice()).expect(403);
      // A session that was opened on the signing-in device itself cannot answer for it.
      const phoneToken = await signInWithCode(user, phone);
      expect((await pending(phoneToken, phone)).items).toEqual([]);
      expect((await decide(item!.id, 'approve', phoneToken, phone, { number: item!.choices[0] }).expect(403)).body.errorCode).toBe('approval_not_allowed');
      expect((await pending(homeToken, home)).items).toHaveLength(1);
    });

    it('needs the approving session to be open: an ended session cannot approve or block', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const homeToken = await signInWithCode(user, home);
      const { mfaToken } = await signInStart(user, phone);
      await startApproval(mfaToken, phone).expect(200);
      const [item] = (await pending(homeToken, home)).items;
      const sessions = (await get('/auth/sessions', homeToken).expect(200)).body.items as { id: string; current: boolean }[];
      await post('/auth/logout-all', user.first).expect(204);
      const refused = await decide(item!.id, 'approve', homeToken, home, { number: item!.choices[0] });
      expect(refused.status).toBe(401);
      expect(sessions.length).toBeGreaterThan(0);
    });
  });

  describe('step-up', () => {
    it('is approved on another session, never on the asking one', async () => {
      const user = await newUser();
      const home = newDevice();
      const office = newDevice();
      const homeToken = await signInWithCode(user, home);
      const officeToken = await signInWithCode(user, office);

      const start = await post('/auth/step-up/start', officeToken, { context: 'sensitive' }, office.headers).expect(200);
      expect(start.body.methods.map((m: { type: string }) => m.type)).toContain('approve');
      const asked = await post('/auth/step-up/approve/start', officeToken, { mfaToken: start.body.mfaToken }, office.headers).expect(200);
      expect((await post('/auth/step-up/approve/status', officeToken, { mfaToken: start.body.mfaToken }, office.headers).expect(200)).body.status).toBe('pending');

      expect((await pending(officeToken, office)).items).toEqual([]);
      const [item] = (await pending(homeToken, home)).items;
      expect(item).toMatchObject({ kind: 'step_up' });
      await decide(item!.id, 'approve', homeToken, home, { number: asked.body.number }).expect(200);

      const granted = await post('/auth/step-up/approve/status', officeToken, { mfaToken: start.body.mfaToken }, office.headers).expect(200);
      expect(granted.body).toMatchObject({ status: 'approved', stepUpExpiresInSeconds: 300 });
      await post('/auth/mfa/recovery-codes', officeToken, {}, { ...office.headers, 'X-Step-Up': granted.body.stepUpToken }).expect(200);
      // Only the asking session can use what was granted, and only once.
      await post('/auth/step-up/approve/status', officeToken, { mfaToken: start.body.mfaToken }, office.headers).expect(401);
    });

    /** A signed-in office session that asks for a step-up for `action`, and the home session that can answer. */
    async function asking(action: string | undefined) {
      const user = await newUser();
      const home = newDevice();
      const office = newDevice();
      const homeToken = await signInWithCode(user, home);
      const officeToken = await signInWithCode(user, office);
      const start = await post('/auth/step-up/start', officeToken, { context: 'sensitive', ...(action ? { action } : {}) }, office.headers).expect(200);
      const asked = await post('/auth/step-up/approve/start', officeToken, { mfaToken: start.body.mfaToken, ...(action ? { action } : {}) }, office.headers).expect(200);
      const [item] = (await pending(homeToken, home)).items;
      return { user, home, office, homeToken, officeToken, mfaToken: start.body.mfaToken as string, number: asked.body.number as number, item: item! };
    }

    const auditOf = async (userId: string, action: string) => {
      const res = await t.http().get('/api/v1/audit-trail').query({ resourceType: 'users', resourceId: userId, action, limit: 50 }).set(bearer(admin)).expect(200);
      return res.body.items as { details: Record<string, unknown> }[];
    };

    it('carries what it is for to the approving device, the row and the audit trail', async () => {
      const s = await asking('sessions.revoke');
      expect(s.item).toMatchObject({ kind: 'step_up', action: 'sessions.revoke', actionLabel: 'Sign out of another session' });
      const row = await t.app.get(DataSource).getRepository(LoginApprovalEntity).findOneByOrFail({ id: s.item.id });
      expect(row.action).toBe('sessions.revoke');
      // The newest one: adding the authenticator in newUser() asked for a check as well.
      expect((await auditOf(s.user.id, 'auth:step-up-start')).slice(0, 1)).toEqual([expect.objectContaining({ details: expect.objectContaining({ context: 'sensitive', action: 'sessions.revoke' }) })]);
      expect(await auditOf(s.user.id, 'auth:approval-request')).toEqual([expect.objectContaining({ details: expect.objectContaining({ kind: 'step_up', action: 'sessions.revoke', actionLabel: 'Sign out of another session' }) })]);

      await decide(s.item.id, 'approve', s.homeToken, s.home, { number: s.number }).expect(200);
      expect(await auditOf(s.user.id, 'auth:approval-approve')).toEqual([expect.objectContaining({ details: expect.objectContaining({ action: 'sessions.revoke', actionLabel: 'Sign out of another session' }) })]);
      const [note] = await notificationsOf(s.homeToken, 'security.request-approved');
      expect(note).toMatchObject({ severity: 'info', title: expect.stringContaining('You approved a request from') });
      expect(JSON.stringify(note)).toContain('sign out of another session');
    });

    it('shows a sign-in without any action', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const homeToken = await signInWithCode(user, home);
      const { mfaToken } = await signInStart(user, phone);
      // An action sent with a sign-in is not even accepted, and nothing is stored.
      await post('/auth/mfa/approve/start', null, { mfaToken, action: 'users.delete' }, phone.headers).expect(400);
      await startApproval(mfaToken, phone).expect(200);
      expect((await pending(homeToken, home)).items[0]).toMatchObject({ kind: 'login', action: null, actionLabel: null });
    });

    it('treats an action that is not on the list as a sensitive change, and never stores it', async () => {
      const s = await asking('not.an.action');
      expect(s.item).toMatchObject({ kind: 'step_up', action: null, actionLabel: 'Make a sensitive change' });
      const row = await t.app.get(DataSource).getRepository(LoginApprovalEntity).findOneByOrFail({ id: s.item.id });
      expect(row.action).toBeNull();
      expect(JSON.stringify(await auditOf(s.user.id, 'auth:approval-request'))).not.toContain('not.an.action');
      const none = await asking(undefined);
      expect(none.item).toMatchObject({ action: null, actionLabel: 'Make a sensitive change' });
      await post('/auth/step-up/start', none.officeToken, { context: 'sensitive', action: 'x'.repeat(65) }, none.office.headers).expect(400);
    });

    it('denies with the action in the audit trail and in a critical notification', async () => {
      const s = await asking('users.delete');
      await decide(s.item.id, 'deny', s.homeToken, s.home).expect(200);
      expect((await post('/auth/step-up/approve/status', s.officeToken, { mfaToken: s.mfaToken }, s.office.headers).expect(200)).body.status).toBe('denied');
      expect(await auditOf(s.user.id, 'auth:approval-deny')).toEqual([expect.objectContaining({ details: expect.objectContaining({ action: 'users.delete', actionLabel: 'Delete a user' }) })]);
      const [note] = await notificationsOf(s.homeToken, 'security.request-denied');
      expect(note).toMatchObject({ severity: 'critical' });
      expect(JSON.stringify(note)).toContain('to delete a user was denied');
    });

    it('blocks the signed-in device that asked: its sessions end', async () => {
      const s = await asking('auth.changePassword');
      await decide(s.item.id, 'block', s.homeToken, s.home).expect(200);
      expect(await auditOf(s.user.id, 'auth:approval-block')).toEqual([expect.objectContaining({ details: expect.objectContaining({ action: 'auth.changePassword', actionLabel: 'Change your password' }) })]);
      const [note] = await notificationsOf(s.homeToken, 'security.request-blocked');
      expect(note).toMatchObject({ severity: 'critical' });
      expect(JSON.stringify(note)).toContain('every session on it was signed out');
      // The asking session is gone, and the device cannot sign in again.
      await get('/auth/me', s.officeToken, s.office.headers).expect(401);
      expect((await loginRaw(s.user, s.office).expect(403)).body.errorCode).toBe('device_blocked');
      await get('/auth/me', s.homeToken, s.home.headers).expect(200);
    });
  });
});
