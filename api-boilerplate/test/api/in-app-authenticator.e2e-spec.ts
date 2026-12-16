import { bearer, createTestApp, createUser, login, type TestApp } from '../app.js';
import { adminToken, randomSuffix, TotpGenerator, waitFor } from './helpers.js';
import { emailStepUp, stepUpHeaders } from './identity-helpers.js';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36';

/** Lists the methods itself: other test files leave a policy that was saved without this one. */
const METHODS = ['sms', 'email', 'totp', 'backup', 'approve', 'passkey', 'inapp'];
const POLICY = (sensitive: boolean) => ({
  security: { mfa: { contexts: { login: { required: false, allowedMethods: METHODS }, sensitive: { required: sensitive, allowedMethods: METHODS } }, rememberDeviceDays: 30 } },
});

interface Device {
  headers: Record<string, string>;
}
const newDevice = (agent = CHROME): Device => ({ headers: { 'X-Device-Id': `device-${randomSuffix()}${randomSuffix()}`, 'User-Agent': agent } });

describe('in-app authenticator', () => {
  let t: TestApp;
  let admin: string;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    await t.http().put('/api/v1/settings').set(bearer(admin)).send({ ...POLICY(true), features: { 'mfa.inapp': { enabled: true } } }).expect(200);
  });
  afterAll(async () => {
    await t.http().put('/api/v1/settings').set(bearer(admin)).send({ ...POLICY(false), features: { 'mfa.inapp': { enabled: true } } }).expect(200);
    await t.close();
  });

  const post = (path: string, token: string | null, body: object = {}, headers: Record<string, string> = {}) => {
    const request = t.http().post(`/api/v1${path}`).set(headers);
    return (token ? request.set(bearer(token)) : request).send(body);
  };
  const get = (path: string, token: string, headers: Record<string, string> = {}) => t.http().get(`/api/v1${path}`).set(headers).set(bearer(token));
  const put = (path: string, token: string, body: object, headers: Record<string, string> = {}) => t.http().put(`/api/v1${path}`).set(headers).set(bearer(token)).send(body);
  const loginRaw = (user: { email: string; password: string }, device?: Device) => t.http().post('/api/v1/auth/login').set(device?.headers ?? {}).send({ email: user.email, password: user.password });

  /** A user with an authenticator app, a first session that passed no second factor, and spare backup codes. */
  async function newUser() {
    const user = await createUser(t, admin);
    const first = (await login(t, user.email, user.password)).accessToken;
    const check = await emailStepUp(t, first);
    const enrollment = (await post('/auth/mfa/enroll', first, {}, check).expect(201)).body;
    const codes = new TotpGenerator(enrollment.secret);
    const confirmed = await post('/auth/mfa/confirm', first, { code: codes.next() }, check).expect(200);
    return { ...user, first, codes, backup: [...(confirmed.body.recoveryCodes as string[])] };
  }
  type TestUser = Awaited<ReturnType<typeof newUser>>;

  /** Signs in on `device` with a backup code: a session that passed a second factor. */
  async function signInWithCode(user: TestUser, device: Device) {
    const required = await loginRaw(user, device).expect(401);
    const done = await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'backup', code: user.backup.shift() }, device.headers).expect(200);
    return done.body.accessToken as string;
  }

  async function turnOn(user: TestUser, token: string, device: Device) {
    const check = await stepUpHeaders(t, token, user.codes);
    return put('/auth/in-app-authenticator', token, { enabled: true }, { ...device.headers, ...check });
  }

  const codeOf = async (token: string, device: Device) => (await get('/auth/in-app-authenticator/code', token, device.headers).expect(200)).body.code as string;
  const signInStart = async (user: TestUser, device: Device) => {
    const required = await loginRaw(user, device).expect(401);
    return { mfaToken: required.body.mfaToken as string, methods: (required.body.methods as { type: string; inApp?: boolean }[]).flatMap((m) => (m.inApp ? [m.type, 'inapp'] : [m.type])) };
  };
  const verifyLogin = (mfaToken: string, code: string, device: Device) => post('/auth/mfa/verify', null, { mfaToken, method: 'inapp', code }, device.headers);

  async function stepUpStart(token: string, device: Device) {
    const start = await post('/auth/step-up/start', token, { context: 'sensitive' }, device.headers).expect(200);
    return { mfaToken: start.body.mfaToken as string, methods: (start.body.methods as { type: string; inApp?: boolean }[]).flatMap((m) => (m.inApp ? [m.type, 'inapp'] : [m.type])) };
  }
  const verifyStepUp = (token: string, mfaToken: string, code: string, device: Device) => post('/auth/step-up/verify', token, { mfaToken, method: 'inapp', code }, device.headers);

  describe('the switch', () => {
    it('starts off, and only a real check turns it on', async () => {
      const user = await newUser();
      const home = newDevice();
      const token = await signInWithCode(user, home);
      const before = (await get('/auth/security-settings', token, home.headers).expect(200)).body;
      expect(before.inappAuthenticator).toEqual({ enabled: false, available: true });
      expect(before.enrolled.inapp).toBe(false);

      const noCheck = await put('/auth/in-app-authenticator', token, { enabled: true }, home.headers);
      expect(noCheck.status).toBe(403);
      expect(noCheck.body.errorCode).toBe('step_up_required');

      expect((await turnOn(user, token, home)).status).toBe(200);
      const after = (await get('/auth/security-settings', token, home.headers).expect(200)).body;
      expect(after.inappAuthenticator).toEqual({ enabled: true, available: true });
      expect(after.enrolled.inapp).toBe(true);
      await waitFor(async () => {
        const res = await get('/notifications', token).expect(200);
        return (res.body.items as { type: string }[]).some((n) => n.type === 'security.inapp-authenticator-on') ? true : undefined;
      });
    });

    it('turns off without a check, and the code stops at once', async () => {
      const user = await newUser();
      const home = newDevice();
      const token = await signInWithCode(user, home);
      await turnOn(user, token, home).then((r) => expect(r.status).toBe(200));
      await codeOf(token, home);

      await put('/auth/in-app-authenticator', token, { enabled: false }, home.headers).expect(200);
      const refused = await get('/auth/in-app-authenticator/code', token, home.headers);
      expect(refused.status).toBe(403);
      expect(refused.body.errorCode).toBe('inapp_off');
      expect((await get('/auth/security-settings', token, home.headers).expect(200)).body.inappAuthenticator.enabled).toBe(false);
      await waitFor(async () => {
        const res = await get('/notifications', token).expect(200);
        return (res.body.items as { type: string }[]).some((n) => n.type === 'security.inapp-authenticator-off') ? true : undefined;
      });
    });

    it('tells a person with nothing to verify with to set up a method first', async () => {
      await t.http().put('/api/v1/settings').set(bearer(admin)).send(POLICY(false)).expect(200);
      try {
        const user = await createUser(t, admin);
        const token = (await login(t, user.email, user.password)).accessToken;
        const refused = await put('/auth/in-app-authenticator', token, { enabled: true });
        expect(refused.status).toBe(403);
        expect(refused.body.errorCode).toBe('mfa_method_unavailable');
        expect((await get('/auth/security-settings', token).expect(200)).body.inappAuthenticator.enabled).toBe(false);
      } finally {
        await t.http().put('/api/v1/settings').set(bearer(admin)).send(POLICY(true)).expect(200);
      }
    });
  });

  describe('showing the code', () => {
    it('is 6 digits, not cached, and only for a session that passed a second factor', async () => {
      const user = await newUser();
      const home = newDevice();
      const token = await signInWithCode(user, home);
      await turnOn(user, token, home).then((r) => expect(r.status).toBe(200));

      const shown = await get('/auth/in-app-authenticator/code', token, home.headers).expect(200);
      expect(shown.headers['cache-control']).toContain('no-store');
      expect(shown.body.code).toMatch(/^\d{6}$/);
      expect(shown.body.periodSeconds).toBe(30);
      expect(shown.body.expiresInSeconds).toBeGreaterThan(0);
      expect(shown.body.expiresInSeconds).toBeLessThanOrEqual(30);

      // The first session passed no second factor and is on no device: it may not show a code.
      const first = await get('/auth/in-app-authenticator/code', user.first);
      expect(first.status).toBe(403);
      expect(first.body.errorCode).toMatch(/^inapp_(off|not_allowed)$/);
      await t.http().get('/api/v1/auth/in-app-authenticator/code').expect(401);
    });

    it('goes with the feature switch', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const token = await signInWithCode(user, home);
      await turnOn(user, token, home).then((r) => expect(r.status).toBe(200));
      await signInWithCode(user, phone);
      expect((await signInStart(user, newDevice())).methods).toContain('inapp');
      await t.http().put('/api/v1/settings').set(bearer(admin)).send({ features: { 'mfa.inapp': { enabled: false, message: 'Off for the test' } } }).expect(200);
      try {
        expect((await get('/auth/in-app-authenticator/code', token, home.headers)).status).toBe(503);
        expect((await signInStart(user, newDevice())).methods).not.toContain('inapp');
        expect((await get('/auth/security-settings', token, home.headers).expect(200)).body.inappAuthenticator.available).toBe(false);
        await put('/auth/in-app-authenticator', token, { enabled: false }, home.headers).expect(200);
      } finally {
        await t.http().put('/api/v1/settings').set(bearer(admin)).send({ features: { 'mfa.inapp': { enabled: true } } }).expect(200);
      }
    });
  });

  describe('signing in on another device', () => {
    it('is offered only while another device that passed a second factor is open', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      expect((await signInStart(user, phone)).methods).not.toContain('inapp');

      const token = await signInWithCode(user, home);
      await turnOn(user, token, home).then((r) => expect(r.status).toBe(200));
      expect((await signInStart(user, phone)).methods).toContain('inapp');
      // The only session that can show a code is on this very device.
      expect((await signInStart(user, home)).methods).not.toContain('inapp');
    });

    it('accepts the code of the other device once, and never counts as an enrolled method', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const token = await signInWithCode(user, home);
      await turnOn(user, token, home).then((r) => expect(r.status).toBe(200));

      const code = await codeOf(token, home);
      const first = await signInStart(user, phone);
      const done = await verifyLogin(first.mfaToken, code, phone);
      expect(done.status).toBe(200);
      expect(done.body.accessToken).toBeTruthy();

      // The same code does not work a second time, on any device.
      const second = await signInStart(user, newDevice(ANDROID));
      const replay = await verifyLogin(second.mfaToken, code, phone);
      expect(replay.status).toBe(401);
      expect(replay.body.errorCode).toBe('mfa_invalid');
    });

    it('takes the code of either authenticator in either box, and records the one that was used', async () => {
      const user = await newUser();
      const home = newDevice();
      const token = await signInWithCode(user, home);
      await turnOn(user, token, home).then((r) => expect(r.status).toBe(200));
      const usedBy = async (accessToken: string) => ((await get('/auth/sessions', accessToken).expect(200)).body.items as { current: boolean; mfaMethod: string | null }[]).find((s) => s.current)?.mfaMethod;

      // The code beside the bell, typed under "Authenticator app".
      const phone = newDevice(ANDROID);
      const first = await signInStart(user, phone);
      const inApp = await codeOf(token, home);
      const asTotp = await post('/auth/mfa/verify', null, { mfaToken: first.mfaToken, method: 'totp', code: inApp }, phone.headers).expect(200);
      expect(await usedBy(asTotp.body.accessToken as string)).toBe('inapp');
      // It is spent, whichever box it is typed in.
      const replay = await signInStart(user, newDevice(ANDROID));
      await post('/auth/mfa/verify', null, { mfaToken: replay.mfaToken, method: 'totp', code: inApp }, phone.headers).expect(401);

      // The code of the authenticator app, typed under "In-app authenticator".
      const tablet = newDevice(ANDROID);
      const second = await signInStart(user, tablet);
      const asInApp = await verifyLogin(second.mfaToken, user.codes.next(), tablet);
      expect(asInApp.status).toBe(200);
      expect(await usedBy(asInApp.body.accessToken as string)).toBe('totp');
    });

    it('does not take an in-app code in the other box when it is off, or for the session that shows it', async () => {
      const user = await newUser();
      const home = newDevice();
      const token = await signInWithCode(user, home);
      await turnOn(user, token, home).then((r) => expect(r.status).toBe(200));
      const own = await codeOf(token, home);
      const asked = await stepUpStart(token, home);
      await post('/auth/step-up/verify', token, { mfaToken: asked.mfaToken, method: 'totp', code: own }, home.headers).expect(401);

      await put('/auth/in-app-authenticator', token, { enabled: false }, home.headers).expect(200);
      const phone = newDevice(ANDROID);
      const attempt = await signInStart(user, phone);
      await post('/auth/mfa/verify', null, { mfaToken: attempt.mfaToken, method: 'totp', code: own }, phone.headers).expect(401);
    });

    it('refuses a wrong code, and the code of a session on the same device', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const homeToken = await signInWithCode(user, home);
      const phoneToken = await signInWithCode(user, phone);
      await turnOn(user, homeToken, home).then((r) => expect(r.status).toBe(200));

      const homeCode = await codeOf(homeToken, home);
      const phoneCode = await codeOf(phoneToken, phone);
      const attempt = await signInStart(user, home);
      expect(attempt.methods).toContain('inapp');
      const wrong = homeCode === '000000' ? '000001' : '000000';
      expect((await verifyLogin(attempt.mfaToken, wrong, home)).status).toBe(401);
      // Signing in on the home device with the home session's own code: refused.
      expect((await verifyLogin(attempt.mfaToken, homeCode, home)).status).toBe(401);
      // The phone session is on another device: its code is good.
      expect((await verifyLogin(attempt.mfaToken, phoneCode, home)).status).toBe(200);
    });

    it('ends the sign-in after five wrong codes, like every other method', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const token = await signInWithCode(user, home);
      await turnOn(user, token, home).then((r) => expect(r.status).toBe(200));
      const good = await codeOf(token, home);
      const wrong = good === '111111' ? '222222' : '111111';
      const attempt = await signInStart(user, phone);
      for (let i = 0; i < 5; i += 1) expect((await verifyLogin(attempt.mfaToken, wrong, phone)).status).toBe(401);
      expect((await verifyLogin(attempt.mfaToken, good, phone)).status).toBe(401);
    });
  });

  describe('confirming an action asked by another session', () => {
    it('refuses the code of the session that asks and accepts the code of another one, once', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const homeToken = await signInWithCode(user, home);
      const phoneToken = await signInWithCode(user, phone);
      await turnOn(user, homeToken, home).then((r) => expect(r.status).toBe(200));

      const asked = await stepUpStart(homeToken, home);
      expect(asked.methods).toContain('inapp');
      const own = await codeOf(homeToken, home);
      const refused = await verifyStepUp(homeToken, asked.mfaToken, own, home);
      expect(refused.status).toBe(401);

      const other = await codeOf(phoneToken, phone);
      const accepted = await verifyStepUp(homeToken, asked.mfaToken, other, home);
      expect(accepted.status).toBe(200);
      expect(accepted.body.stepUpToken).toBeTruthy();

      const again = await stepUpStart(homeToken, home);
      const replay = await verifyStepUp(homeToken, again.mfaToken, other, home);
      expect(replay.status).toBe(401);
    });

    it('is not offered when the asking session is the only one that could show a code', async () => {
      const user = await newUser();
      const home = newDevice();
      const homeToken = await signInWithCode(user, home);
      await turnOn(user, homeToken, home).then((r) => expect(r.status).toBe(200));
      const asked = await stepUpStart(homeToken, home);
      expect(asked.methods).not.toContain('inapp');
    });

    it('cannot be used by a person who has it off', async () => {
      const user = await newUser();
      const home = newDevice();
      const phone = newDevice(ANDROID);
      const homeToken = await signInWithCode(user, home);
      const phoneToken = await signInWithCode(user, phone);
      const asked = await stepUpStart(homeToken, home);
      expect(asked.methods).not.toContain('inapp');
      const refused = await verifyStepUp(homeToken, asked.mfaToken, '123456', home);
      expect(refused.status).toBe(400);
      expect(refused.body.errorCode).toBe('mfa_method_unavailable');
      expect((await get('/auth/in-app-authenticator/code', phoneToken, phone.headers)).status).toBe(403);
    });
  });
});
