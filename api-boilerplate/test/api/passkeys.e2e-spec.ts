import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';
import { PasskeyChallengeEntity, PasskeyEntity } from '../../dist/auth/passkeys/passkey.entities.js';
import { bearer, createTestApp, createUser, type TestApp } from '../app.js';
import { adminToken, randomSuffix, waitFor } from './helpers.js';
import { SoftwareAuthenticator } from './software-authenticator.js';
import { emailStepUp } from './identity-helpers.js';

const METHODS = ['sms', 'email', 'totp', 'backup', 'approve', 'passkey', 'inapp'];
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36';

const policy = (loginRequired: boolean, allowed = METHODS) => ({
  security: {
    mfa: {
      contexts: {
        login: { required: loginRequired, allowedMethods: allowed },
        sensitive: { required: true, allowedMethods: allowed },
      },
      rememberDeviceDays: 30,
    },
  },
});

interface Device {
  headers: Record<string, string>;
}
const newDevice = (): Device => ({ headers: { 'X-Device-Id': `device-${randomSuffix()}${randomSuffix()}`, 'User-Agent': CHROME } });

describe('passkeys', () => {
  let t: TestApp;
  let admin: string;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    await settings(policy(false));
  });
  afterAll(async () => {
    const relaxed = { required: false, allowedMethods: METHODS };
    await settings({ security: { mfa: { contexts: { login: relaxed, sensitive: relaxed }, rememberDeviceDays: 30 } }, features: { 'auth.passkey': { enabled: true }, 'mfa.passkey': { enabled: true } } });
    await t.close();
  });

  const settings = (body: object) => t.http().put('/api/v1/settings').set(bearer(admin)).send(body).expect(200);
  const post = (path: string, token: string | null, body: object = {}, headers: Record<string, string> = {}) => {
    const request = t.http().post(`/api/v1${path}`).set(headers);
    return (token ? request.set(bearer(token)) : request).send(body);
  };
  const get = (path: string, token: string, headers: Record<string, string> = {}) => t.http().get(`/api/v1${path}`).set(headers).set(bearer(token));
  const passwordLogin = (user: { email: string; password: string }, device: Device = newDevice()) =>
    t.http().post('/api/v1/auth/login').set(device.headers).send({ email: user.email, password: user.password });

  /** A user with a password, signed in on a device: the person who wants a passkey. */
  async function newUser(device: Device = newDevice()) {
    const user = await createUser(t, admin);
    const tokens = (await passwordLogin(user, device).expect(200)).body as { accessToken: string; refreshToken: string };
    // Adding the first passkey asks for a code to the verified email.
    const check = await emailStepUp(t, tokens.accessToken);
    return { ...user, token: tokens.accessToken, device, check };
  }
  type TestUser = Awaited<ReturnType<typeof newUser>>;

  const auditOf = async (userId: string, action: string) => {
    const res = await t.http().get('/api/v1/audit-trail').query({ resourceType: 'users', resourceId: userId, action, limit: 50 }).set(bearer(admin)).expect(200);
    return res.body.items as { outcome: string; details: Record<string, unknown> }[];
  };
  const notificationsOf = (token: string, type: string) =>
    waitFor(async () => {
      const res = await get('/notifications', token).expect(200);
      const hits = (res.body.items as { type: string; severity: string; title: string; body?: string }[]).filter((n) => n.type === type);
      return hits.length > 0 ? hits : undefined;
    });

  /** Adds a passkey on `user`'s session, with the email check of `newUser` unless another step-up token is given. */
  async function addPasskey(user: TestUser, authenticator = new SoftwareAuthenticator(), name?: string, stepUpToken?: string, ceremony: object = {}) {
    const options = await post('/auth/passkeys/register/options', user.token, {}, { ...user.device.headers, ...(stepUpToken ? { 'X-Step-Up': stepUpToken } : user.check) }).expect(200);
    const response = authenticator.create(options.body.options, ceremony);
    const res = await post('/auth/passkeys/register/verify', user.token, { ...(name ? { name } : {}), response }, user.device.headers);
    return { authenticator, options: options.body.options, res };
  }

  /** The step-up check answered with a passkey: the token to send in X-Step-Up. */
  async function stepUpWithPasskey(user: TestUser, authenticator: SoftwareAuthenticator, action = 'sessions.revokeOthers') {
    const start = await post('/auth/step-up/start', user.token, { context: 'sensitive', action }, user.device.headers).expect(200);
    expect(start.body.methods.map((m: { type: string }) => m.type)).toContain('passkey');
    const options = await post('/auth/step-up/passkey/options', user.token, { mfaToken: start.body.mfaToken }, user.device.headers).expect(200);
    expect(options.body.options.userVerification).toBe('required');
    const granted = await post(
      '/auth/step-up/passkey/verify',
      user.token,
      { mfaToken: start.body.mfaToken, response: authenticator.get(options.body.options) },
      user.device.headers,
    ).expect(200);
    return granted.body.stepUpToken as string;
  }

  const loginOptions = () => post('/auth/passkey/options', null).expect(200);
  async function passkeyLogin(authenticator: SoftwareAuthenticator, device: Device, ceremony: object = {}, body: object = {}) {
    const started = await loginOptions();
    const response = authenticator.get(started.body.options, ceremony);
    return { started, res: await post('/auth/passkey/login', null, { ticket: started.body.ticket, response, ...body }, device.headers), response };
  }

  describe('adding and managing passkeys', () => {
    it('needs a signed-in person who confirmed a code sent to their email', async () => {
      await post('/auth/passkeys/register/options', null).expect(401);
      await get('/auth/passkeys', '').expect(401);
      const user = await newUser();
      const refused = await post('/auth/passkeys/register/options', user.token, {}, user.device.headers).expect(403);
      expect(refused.body.errorCode).toBe('step_up_required');
      const { res } = await addPasskey(user, new SoftwareAuthenticator(), 'Work laptop');
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: 'Work laptop', lastUsedAt: null, deviceType: 'singleDevice', backedUp: false });
      const list = (await get('/auth/passkeys', user.token).expect(200)).body.items;
      expect(list).toHaveLength(1);
      expect(JSON.stringify(list)).not.toMatch(/publicKey|credentialId|counter|userHandle/);
    });

    it('hands out options tied to the configured domain, with an opaque user handle', async () => {
      const user = await newUser();
      const options = (await post('/auth/passkeys/register/options', user.token, {}, { ...user.device.headers, ...user.check }).expect(200)).body.options;
      expect(options.rp.id).toBe('localhost');
      expect(options.attestation).toBe('none');
      expect(options.excludeCredentials ?? []).toEqual([]);
      expect(options.authenticatorSelection).toMatchObject({ residentKey: 'preferred', userVerification: 'preferred' });
      expect(options.pubKeyCredParams.map((p: { alg: number }) => p.alg)).toEqual([-7, -8, -257]);
      const handle = Buffer.from(options.user.id, 'base64url');
      expect(handle).toHaveLength(32);
      const text = handle.toString('utf8') + options.user.id;
      expect(text).not.toContain(user.email);
      expect(text).not.toContain(user.id);
      expect(createHash('sha256').update(user.id).digest('base64url')).not.toBe(options.user.id);
    });

    it('keeps one handle for all the passkeys of a person, and a name for each', async () => {
      const user = await newUser();
      const first = await addPasskey(user, new SoftwareAuthenticator());
      expect(first.res.body.name).toBe('Passkey 1');
      // The policy asks for a check before a second passkey: answered with the first one.
      const stepUp = await stepUpWithPasskey(user, first.authenticator, 'passkeys.registerOptions');
      const second = await addPasskey(user, new SoftwareAuthenticator(), undefined, stepUp);
      expect(second.res.status).toBe(201);
      expect(second.options.user.id).toBe(first.options.user.id);
      expect(second.options.excludeCredentials.map((c: { id: string }) => c.id)).toEqual([first.authenticator.id]);
      expect(second.res.body.name).toBe('Passkey 2');
    });

    it('asks for a step-up before a person who has a method adds another passkey', async () => {
      const user = await newUser();
      await addPasskey(user);
      const refused = await post('/auth/passkeys/register/options', user.token, {}, user.device.headers).expect(403);
      expect(refused.body.errorCode).toBe('step_up_required');
    });

    it('refuses an answer from another origin, a replayed one, and a passkey that is already saved', async () => {
      const user = await newUser();
      const authenticator = new SoftwareAuthenticator();
      const wrong = await addPasskey(user, authenticator, undefined, undefined, { origin: 'https://evil.example' });
      expect(wrong.res.status).toBe(401);
      expect(wrong.res.body.errorCode).toBe('passkey_invalid');
      expect((await auditOf(user.id, 'auth:passkey-add')).find((e) => e.outcome === 'denied')?.details).toMatchObject({ reason: 'origin' });

      const options = (await post('/auth/passkeys/register/options', user.token, {}, { ...user.device.headers, ...user.check }).expect(200)).body.options;
      const response = authenticator.create(options);
      await post('/auth/passkeys/register/verify', user.token, { response }, user.device.headers).expect(201);
      // The same answer again: its challenge is gone.
      const replay = await post('/auth/passkeys/register/verify', user.token, { response }, user.device.headers).expect(400);
      expect(replay.body.errorCode).toBe('passkey_expired');
      // The same device cannot be saved twice (the browser would refuse; a hand-made request is refused too).
      const stepUp = await stepUpWithPasskey(user, authenticator);
      const again = await addPasskey(user, authenticator, undefined, stepUp);
      expect(again.res.status).toBe(409);
      expect(again.res.body.errorCode).toBe('passkey_exists');
    });

    it('binds the challenge to the session that asked for it', async () => {
      const user = await newUser();
      const other = await newUser();
      const authenticator = new SoftwareAuthenticator();
      const options = (await post('/auth/passkeys/register/options', user.token, {}, { ...user.device.headers, ...user.check }).expect(200)).body.options;
      const stolen = await post('/auth/passkeys/register/verify', other.token, { response: authenticator.create(options) }, other.device.headers);
      expect(stolen.status).toBe(400);
      expect(stolen.body.errorCode).toBe('passkey_expired');
    });

    it('expires a challenge after two minutes', async () => {
      const user = await newUser();
      const authenticator = new SoftwareAuthenticator();
      const options = (await post('/auth/passkeys/register/options', user.token, {}, { ...user.device.headers, ...user.check }).expect(200)).body.options;
      const challenges = t.app.get(DataSource).getRepository(PasskeyChallengeEntity);
      await challenges.update({ userId: user.id }, { expiresAt: new Date(Date.now() - 1000) });
      const late = await post('/auth/passkeys/register/verify', user.token, { response: authenticator.create(options) }, user.device.headers);
      expect(late.body.errorCode).toBe('passkey_expired');
    });

    it('lists, renames, and keeps one person away from the passkeys of another', async () => {
      const user = await newUser();
      const other = await newUser();
      const { res } = await addPasskey(user, new SoftwareAuthenticator(), 'Old name');
      const id = res.body.id as string;
      const renamed = await t.http().patch(`/api/v1/auth/passkeys/${id}`).set(bearer(user.token)).send({ name: '  Phone  ' }).expect(200);
      expect(renamed.body.name).toBe('Phone');
      await t.http().patch(`/api/v1/auth/passkeys/${id}`).set(bearer(user.token)).send({ name: '' }).expect(400);
      await t.http().patch(`/api/v1/auth/passkeys/${id}`).set(bearer(other.token)).send({ name: 'Mine now' }).expect(404);
      // Somebody with no way to verify is stopped at the step-up; either way the passkey is untouched.
      await t.http().delete(`/api/v1/auth/passkeys/${id}`).set(bearer(other.token)).expect(403);
      expect((await get('/auth/passkeys', other.token).expect(200)).body.items).toEqual([]);
      expect((await auditOf(user.id, 'auth:passkey-rename'))[0]?.details).toMatchObject({ from: 'Old name', name: 'Phone' });
    });

    it('removes a passkey only after a step-up, audits it and tells the person', async () => {
      const user = await newUser();
      const { authenticator, res } = await addPasskey(user, new SoftwareAuthenticator(), 'Old laptop');
      const id = res.body.id as string;
      const refused = await t.http().delete(`/api/v1/auth/passkeys/${id}`).set(bearer(user.token)).set(user.device.headers).expect(403);
      expect(refused.body.errorCode).toBe('step_up_required');
      const stepUp = await stepUpWithPasskey(user, authenticator, 'passkeys.remove');
      await t.http().delete(`/api/v1/auth/passkeys/${id}`).set(bearer(user.token)).set({ ...user.device.headers, 'X-Step-Up': stepUp }).expect(204);
      expect((await get('/auth/passkeys', user.token).expect(200)).body.items).toEqual([]);
      expect((await auditOf(user.id, 'auth:passkey-remove'))[0]?.details).toMatchObject({ name: 'Old laptop' });
      const [added] = await notificationsOf(user.token, 'security.passkey-added');
      expect(added).toMatchObject({ severity: 'info', title: 'A passkey was added' });
      const [removed] = await notificationsOf(user.token, 'security.passkey-removed');
      expect(removed).toMatchObject({ severity: 'warning', title: 'A passkey was removed' });
      expect(removed?.body).toContain('Old laptop');
      // The removed passkey no longer signs anyone in.
      const signIn = await passkeyLogin(authenticator, newDevice());
      expect(signIn.res.status).toBe(401);
      expect(signIn.res.body.errorCode).toBe('passkey_unknown');
    });

    it('stops at 20 passkeys', async () => {
      const user = await newUser();
      const { authenticator } = await addPasskey(user);
      const repo = t.app.get(DataSource).getRepository(PasskeyEntity);
      const mine = await repo.findOneByOrFail({ userId: user.id });
      for (let n = 0; n < 19; n++) await repo.insert({ ...mine, id: crypto.randomUUID(), credentialId: `filler-${n}-${randomSuffix()}`, name: `Filler ${n}` });
      const stepUp = await stepUpWithPasskey(user, authenticator, 'passkeys.registerOptions');
      const full = await post('/auth/passkeys/register/options', user.token, {}, { ...user.device.headers, 'X-Step-Up': stepUp }).expect(409);
      expect(full.body.errorCode).toBe('passkey_limit');
    });
  });

  describe('signing in with a passkey', () => {
    async function withPasskey(device: Device = newDevice()) {
      const user = await newUser(device);
      const { authenticator } = await addPasskey(user, new SoftwareAuthenticator(), 'Laptop', undefined, { synced: true });
      return { user, authenticator };
    }

    it('signs in with nothing typed, through the same pipeline as a password', async () => {
      const { user, authenticator } = await withPasskey();
      const phone = newDevice();
      const { res } = await passkeyLogin(authenticator, phone);
      expect(res.status).toBe(200);
      expect(res.body.accessToken).toEqual(expect.any(String));
      const me = await get('/auth/me', res.body.accessToken, phone.headers).expect(200);
      expect(me.body.id).toBe(user.id);

      const logins = await auditOf(user.id, 'auth:login');
      expect(logins.find((e) => e.details.firstFactor === 'passkey')?.details).toMatchObject({ mfa: 'passkey', firstFactor: 'passkey', newDevice: true });
      // A new device raises the new-device alert, as with any other first factor.
      expect((await auditOf(user.id, 'auth:new-device')).length).toBeGreaterThan(0);
      const list = (await get('/auth/passkeys', user.token).expect(200)).body.items;
      expect(list[0].lastUsedAt).not.toBeNull();
      expect(list[0]).toMatchObject({ deviceType: 'multiDevice', backedUp: true });
    });

    it('counts a verified passkey as the second factor, also when the organization asks for one at sign-in', async () => {
      const { authenticator } = await withPasskey();
      await settings(policy(true));
      try {
        const { res } = await passkeyLogin(authenticator, newDevice());
        expect(res.status).toBe(200);
        expect(res.body.accessToken).toEqual(expect.any(String));
      } finally {
        await settings(policy(false));
      }
    });

    it('goes on like a password when the device did not verify the person', async () => {
      const { authenticator } = await withPasskey();
      await settings(policy(true));
      try {
        const { res } = await passkeyLogin(authenticator, newDevice(), { userVerified: false });
        expect(res.status).toBe(401);
        expect(res.body.errorCode).toBe('mfa_required');
        expect(res.body.methods.map((m: { type: string }) => m.type)).toContain('passkey');
      } finally {
        await settings(policy(false));
      }
    });

    it('works once per challenge', async () => {
      const { authenticator } = await withPasskey();
      const started = await loginOptions();
      const response = authenticator.get(started.body.options);
      await post('/auth/passkey/login', null, { ticket: started.body.ticket, response }).expect(200);
      const replay = await post('/auth/passkey/login', null, { ticket: started.body.ticket, response }).expect(400);
      expect(replay.body.errorCode).toBe('passkey_expired');
      // Not even with a fresh signature: the challenge was spent.
      const again = await post('/auth/passkey/login', null, { ticket: started.body.ticket, response: authenticator.get(started.body.options) }).expect(400);
      expect(again.body.errorCode).toBe('passkey_expired');
    });

    it('refuses an answer meant for another challenge or another ticket', async () => {
      const { authenticator } = await withPasskey();
      const first = await loginOptions();
      const second = await loginOptions();
      const crossed = await post('/auth/passkey/login', null, { ticket: second.body.ticket, response: authenticator.get(first.body.options) });
      expect(crossed.status).toBe(401);
      expect(crossed.body.errorCode).toBe('passkey_invalid');
      await post('/auth/passkey/login', null, { ticket: 'x'.repeat(43), response: authenticator.get(first.body.options) }).expect(400);
    });

    it('refuses another origin and another domain, and records why', async () => {
      const { user, authenticator } = await withPasskey();
      const origin = await passkeyLogin(authenticator, newDevice(), { origin: 'https://evil.example' });
      expect(origin.res.status).toBe(401);
      expect(origin.res.body.errorCode).toBe('passkey_invalid');
      const domain = await passkeyLogin(authenticator, newDevice(), { rpId: 'evil.example' });
      expect(domain.res.status).toBe(401);
      const reasons = (await auditOf(user.id, 'auth:login')).filter((e) => e.outcome === 'denied').map((e) => e.details.reason);
      expect(reasons).toEqual(expect.arrayContaining(['passkey-origin', 'passkey-rp-id']));
    });

    it('refuses a passkey whose counter did not go up, and still takes one that never counts', async () => {
      const { user, authenticator } = await withPasskey();
      expect((await passkeyLogin(authenticator, newDevice(), { counter: 10 })).res.status).toBe(200);
      const same = await passkeyLogin(authenticator, newDevice(), { counter: 10 });
      expect(same.res.status).toBe(401);
      expect(same.res.body.errorCode).toBe('passkey_cloned');
      const lower = await passkeyLogin(authenticator, newDevice(), { counter: 3 });
      expect(lower.res.body.errorCode).toBe('passkey_cloned');
      expect((await auditOf(user.id, 'auth:login')).some((e) => e.details.reason === 'passkey-counter-regression')).toBe(true);
      // A later, higher counter works again.
      expect((await passkeyLogin(authenticator, newDevice(), { counter: 11 })).res.status).toBe(200);

      // Synced passkeys on some platforms always answer 0: nothing to compare, so nothing is refused.
      const zero = await newUser();
      const { authenticator: flat } = await addPasskey(zero, new SoftwareAuthenticator(), undefined, undefined, { counter: 0 });
      expect((await passkeyLogin(flat, newDevice(), { counter: 0 })).res.status).toBe(200);
      expect((await passkeyLogin(flat, newDevice(), { counter: 0 })).res.status).toBe(200);
    });

    it('says plainly when the passkey is not known, and does not sign in with a wrong user handle', async () => {
      const stranger = new SoftwareAuthenticator();
      const unknown = await passkeyLogin(stranger, newDevice());
      expect(unknown.res.status).toBe(401);
      expect(unknown.res.body.errorCode).toBe('passkey_unknown');

      const { authenticator } = await withPasskey();
      authenticator.userHandle = Buffer.from('someone else').toString('base64url');
      const handle = await passkeyLogin(authenticator, newDevice());
      expect(handle.res.status).toBe(401);
      expect(handle.res.body.errorCode).toBe('passkey_invalid');
    });

    it('keeps a blocked device out, with the right passkey', async () => {
      const home = newDevice();
      const { user, authenticator } = await withPasskey(home);
      const away = newDevice();
      expect((await passkeyLogin(authenticator, away)).res.status).toBe(200);
      const devices = (await get('/auth/devices', user.token, home.headers).expect(200)).body as { id: string; current: boolean }[];
      const other = devices.find((d) => !d.current)!;
      await t.http().post(`/api/v1/auth/devices/${other.id}/block`).set(bearer(user.token)).set(home.headers).expect(204);
      const refused = await passkeyLogin(authenticator, away);
      expect(refused.res.status).toBe(403);
      expect(refused.res.body.errorCode).toBe('device_blocked');
      expect((await passkeyLogin(authenticator, home)).res.status).toBe(200);
    });

    it('does not sign in someone who is suspended, and counts a bad signature toward the lockout', async () => {
      const { user, authenticator } = await withPasskey();
      await t.http().patch(`/api/v1/users/${user.id}/status`).set(bearer(admin)).send({ status: 'suspended' }).expect(200);
      const refused = await passkeyLogin(authenticator, newDevice());
      expect(refused.res.status).toBe(401);
      await t.http().patch(`/api/v1/users/${user.id}/status`).set(bearer(admin)).send({ status: 'active' }).expect(200);

      const locked = await withPasskey();
      for (let n = 0; n < 3; n++) expect((await passkeyLogin(locked.authenticator, newDevice(), { origin: 'https://evil.example' })).res.status).toBe(401);
      const after = await passkeyLogin(locked.authenticator, newDevice());
      expect(after.res.status).toBe(401);
      expect(after.res.body.errorCode).toBe('passkey_invalid');
      expect((await passwordLogin(locked.user).expect(401)).body.errorCode).toBeUndefined();
    });

    it('answers 503 while its feature switch is off, and the passkeys stay in the list', async () => {
      const { user, authenticator } = await withPasskey();
      await settings({ features: { 'auth.passkey': { enabled: false, message: 'Passkeys are paused' } } });
      try {
        const options = await post('/auth/passkey/options', null).expect(503);
        expect(options.body).toMatchObject({ errorCode: 'feature_disabled', feature: 'auth.passkey', message: 'Passkeys are paused' });
        await post('/auth/passkey/login', null, { ticket: 'x'.repeat(43), response: authenticator.get({ challenge: 'AAAA' }) }).expect(503);
        expect((await get('/auth/passkeys', user.token).expect(200)).body.items).toHaveLength(1);
        // Adding still works while the passkey is also allowed as a second factor.
        const stepUp = await stepUpWithPasskey(user, authenticator, 'passkeys.registerOptions');
        await post('/auth/passkeys/register/options', user.token, {}, { ...user.device.headers, 'X-Step-Up': stepUp }).expect(200);
      } finally {
        await settings({ features: { 'auth.passkey': { enabled: true } } });
      }
      await post('/auth/passkey/options', null).expect(200);
    });
  });

  describe('as a second factor', () => {
    async function withPasswordAndPasskey() {
      const user = await newUser();
      const { authenticator } = await addPasskey(user);
      return { user, authenticator };
    }

    /** The password step, with the organization asking for a second check at sign-in. */
    async function startLogin(user: TestUser, device: Device = newDevice()) {
      await settings(policy(true));
      const required = await passwordLogin(user, device).expect(401);
      return { mfaToken: required.body.mfaToken as string, methods: required.body.methods as { type: string }[], device };
    }

    afterEach(async () => {
      await settings({ ...policy(false), features: { 'mfa.passkey': { enabled: true } } });
    });

    it('is offered after the password and finishes the sign-in', async () => {
      const { user, authenticator } = await withPasswordAndPasskey();
      const { mfaToken, methods, device } = await startLogin(user);
      expect(methods.map((m) => m.type)).toContain('passkey');
      const options = await post('/auth/mfa/passkey/options', null, { mfaToken }, device.headers).expect(200);
      expect(options.body.options.userVerification).toBe('required');
      expect(options.body.options.allowCredentials.map((c: { id: string }) => c.id)).toEqual([authenticator.id]);
      const done = await post('/auth/mfa/passkey/verify', null, { mfaToken, response: authenticator.get(options.body.options) }, device.headers).expect(200);
      await get('/auth/me', done.body.accessToken, device.headers).expect(200);
      expect((await auditOf(user.id, 'auth:login')).find((e) => e.outcome === 'success' && e.details.mfa === 'passkey')?.details).toMatchObject({ firstFactor: 'password' });
      // The sign-in is complete: the same token cannot be used again.
      await post('/auth/mfa/passkey/options', null, { mfaToken }, device.headers).expect(401);
    });

    it('needs the device to verify the person, and refuses a passkey of somebody else', async () => {
      const { user, authenticator } = await withPasswordAndPasskey();
      const someoneElse = await withPasswordAndPasskey();
      const { mfaToken, device } = await startLogin(user);
      const options = (await post('/auth/mfa/passkey/options', null, { mfaToken }, device.headers).expect(200)).body.options;
      const unverified = await post('/auth/mfa/passkey/verify', null, { mfaToken, response: authenticator.get(options, { userVerified: false }) }, device.headers).expect(401);
      expect(unverified.body.errorCode).toBe('passkey_not_verified');

      const next = await startLogin(user);
      const nextOptions = (await post('/auth/mfa/passkey/options', null, { mfaToken: next.mfaToken }, next.device.headers).expect(200)).body.options;
      const foreign = await post('/auth/mfa/passkey/verify', null, { mfaToken: next.mfaToken, response: someoneElse.authenticator.get(nextOptions) }, next.device.headers).expect(401);
      expect(foreign.body.errorCode).toBe('passkey_unknown');
    });

    it('is not offered to a person with no passkey, nor when the policy leaves it out or its switch is off', async () => {
      const plain = await newUser();
      const { user } = await withPasswordAndPasskey();
      await settings(policy(true));
      const noPasskey = await passwordLogin(plain).expect(401);
      expect(noPasskey.body.methods.map((m: { type: string }) => m.type)).not.toContain('passkey');
      await post('/auth/mfa/passkey/options', null, { mfaToken: noPasskey.body.mfaToken }).expect(400);

      await settings(policy(true, ['sms', 'email', 'totp', 'backup', 'approve']));
      expect(((await passwordLogin(user).expect((r) => expect([401, 403]).toContain(r.status))).body.methods ?? []).map((m: { type: string }) => m.type)).not.toContain('passkey');
      await settings(policy(true));
      await settings({ features: { 'mfa.passkey': { enabled: false } } });
      const off = await passwordLogin(user);
      expect([401, 503]).toContain(off.status);
      expect((off.body.methods ?? []).map((m: { type: string }) => m.type)).not.toContain('passkey');
      await post('/auth/mfa/passkey/options', null, { mfaToken: 'x'.repeat(43) }).expect(503);
    });

    it('ends the sign-in and locks the account after too many wrong answers', async () => {
      const { user, authenticator } = await withPasswordAndPasskey();
      const { mfaToken, device } = await startLogin(user);
      for (let n = 0; n < 3; n++) {
        const options = (await post('/auth/mfa/passkey/options', null, { mfaToken }, device.headers).expect(200)).body.options;
        await post('/auth/mfa/passkey/verify', null, { mfaToken, response: authenticator.get(options, { origin: 'https://evil.example' }) }, device.headers).expect(401);
      }
      await passwordLogin(user).expect(401);
      expect((await auditOf(user.id, 'auth:lockout')).length).toBeGreaterThan(0);
    });
  });

  describe('as a step-up', () => {
    it('lets a verified passkey unlock a sensitive action, and shows what it is for', async () => {
      const user = await newUser();
      const { authenticator } = await addPasskey(user);
      const phone = newDevice();
      expect((await passkeyLogin(authenticator, phone)).res.status).toBe(200);

      const token = await stepUpWithPasskey(user, authenticator, 'sessions.revokeOthers');
      await post('/auth/sessions/revoke-others', user.token, {}, { ...user.device.headers, 'X-Step-Up': token }).expect(200);
      const steps = await auditOf(user.id, 'auth:step-up');
      expect(steps.find((e) => e.details.method === 'passkey')?.details).toMatchObject({ context: 'sensitive' });
      const started = await auditOf(user.id, 'auth:step-up-start');
      expect(started.some((e) => e.details.action === 'sessions.revokeOthers')).toBe(true);
    });

    it('refuses an unverified answer, and an answer to somebody else\'s options', async () => {
      const user = await newUser();
      const { authenticator } = await addPasskey(user);
      const start = await post('/auth/step-up/start', user.token, { context: 'sensitive' }, user.device.headers).expect(200);
      const options = (await post('/auth/step-up/passkey/options', user.token, { mfaToken: start.body.mfaToken }, user.device.headers).expect(200)).body.options;
      const unverified = await post('/auth/step-up/passkey/verify', user.token, { mfaToken: start.body.mfaToken, response: authenticator.get(options, { userVerified: false }) }, user.device.headers);
      expect(unverified.status).toBe(401);
      expect(unverified.body.errorCode).toBe('passkey_not_verified');

      const other = await newUser();
      await post('/auth/step-up/passkey/options', other.token, { mfaToken: start.body.mfaToken }, other.device.headers).expect(401);
    });

    it('is a different ceremony from sign-in: a sign-in challenge does not unlock a step-up', async () => {
      const user = await newUser();
      const { authenticator } = await addPasskey(user);
      const started = await loginOptions();
      const start = await post('/auth/step-up/start', user.token, { context: 'sensitive' }, user.device.headers).expect(200);
      const stale = await post('/auth/step-up/passkey/verify', user.token, { mfaToken: start.body.mfaToken, response: authenticator.get(started.body.options) }, user.device.headers);
      expect(stale.status).toBe(400);
      expect(stale.body.errorCode).toBe('passkey_expired');
    });
  });

  describe('the challenge table', () => {
    it('never keeps a ticket, only its hash, and drops what is old', async () => {
      const started = await loginOptions();
      const repo = t.app.get(DataSource).getRepository(PasskeyChallengeEntity);
      const rows = await repo.find({ where: { purpose: 'login' } });
      expect(rows.some((row) => row.binding === started.body.ticket)).toBe(false);
      expect(rows.some((row) => row.binding === createHash('sha256').update(started.body.ticket).digest('hex'))).toBe(true);
      await repo.createQueryBuilder().update().set({ expiresAt: new Date(Date.now() - 2 * 3_600_000) }).where('expires_at > :past', { past: new Date(0) }).execute();
      const { PasskeysService } = await import('../../dist/auth/passkeys/passkeys.service.js');
      expect(await t.app.get(PasskeysService).purge()).toBeGreaterThan(0);
    });
  });
});
