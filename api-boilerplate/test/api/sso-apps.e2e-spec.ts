import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { env, resetEnvCache } from '../../dist/config/env.js';
import { bearer, createTestApp, createUser, login, type TestApp } from '../app.js';
import { adminToken, randomSuffix, TotpGenerator, waitFor } from './helpers.js';
import { emailStepUp, stepUpHeaders } from './identity-helpers.js';

const ISSUER = 'https://secure.example.test';
const CALLBACK = 'http://localhost:4100/callback';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36';
const SENSITIVE = (required: boolean) => ({ security: { mfa: { contexts: { sensitive: { required } } } } });

/** What an app outside the dashboard can ask of the core: step-up with a sentence, and in-app messages. */
describe('apps signed in through single sign-on', () => {
  let t: TestApp;
  let admin: string;
  let app: { clientId: string; secret: string };
  let quiet: { clientId: string; secret: string };

  const post = (path: string, token: string | null, body: object = {}, headers: Record<string, string> = {}) => {
    const request = t.http().post(`/api/v1${path}`).set(headers);
    return (token ? request.set(bearer(token)) : request).send(body);
  };

  const register = async (name: string, allowedScopes: string[]) => {
    const res = await t
      .http()
      .post('/api/v1/sso/clients')
      .set({ ...bearer(admin), ...(await stepUpHeaders(t, admin)) })
      .send({ name, type: 'confidential', redirectUris: [CALLBACK], allowedScopes })
      .expect(201);
    return { clientId: res.body.client.clientId as string, secret: res.body.clientSecret as string };
  };

  /** A user with an authenticator, and a dashboard session verified with a backup code (the one that can answer approvals). */
  async function newUser() {
    const user = await createUser(t, admin);
    const first = (await login(t, user.email, user.password)).accessToken;
    const check = await emailStepUp(t, first);
    const enrollment = (await post('/auth/mfa/enroll', first, {}, check).expect(201)).body;
    const codes = new TotpGenerator(enrollment.secret);
    const confirmed = await post('/auth/mfa/confirm', first, { code: codes.next() }, check).expect(200);
    const backup = [...(confirmed.body.recoveryCodes as string[])];
    const device = { 'X-Device-Id': `device-${randomSuffix()}${randomSuffix()}`, 'User-Agent': CHROME };
    const required = await t.http().post('/api/v1/auth/login').set(device).send({ email: user.email, password: user.password }).expect(401);
    const done = await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'backup', code: backup.shift() }, device).expect(200);
    return { ...user, codes, home: done.body.accessToken as string, homeDevice: device };
  }
  type User = Awaited<ReturnType<typeof newUser>>;

  /** The BFF's part of single sign-on, then the app's token request. Returns the app's access token. */
  async function signInToApp(user: User, client = app, scope = 'openid api offline_access notifications') {
    const verifier = randomBytes(32).toString('base64url');
    const authorized = await t
      .http()
      .post('/api/v1/sso/authorize')
      .set(bearer(user.home))
      .send({ clientId: client.clientId, redirectUri: CALLBACK, responseType: 'code', scope, state: 'state-1234', nonce: 'nonce-1234', codeChallenge: createHash('sha256').update(verifier).digest('base64url'), codeChallengeMethod: 'S256' })
      .expect(200);
    const code = new URL(authorized.body.redirectTo as string).searchParams.get('code')!;
    const res = await t.http().post('/api/v1/sso/token').send({ grantType: 'authorization_code', clientId: client.clientId, clientSecret: client.secret, code, codeVerifier: verifier, redirectUri: CALLBACK }).expect(200);
    return res.body.access_token as string;
  }

  /** The messages from apps in someone's inbox (the sign-in notices of the test users are not what is tested here). */
  const inbox = async (token: string) => ((await t.http().get('/api/v1/notifications').query({ category: 'app' }).set(bearer(token)).expect(200)).body.items as { category: string; severity: string; title: string; body: string; type: string }[]);

  beforeAll(async () => {
    process.env.SSO_ISSUER = ISSUER;
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    process.env.SSO_SIGNING_KEYS = `e2e-apps:${privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')}`;
    resetEnvCache();
    expect(env().SSO_SIGNING_KEYS).toHaveLength(1);
    t = await createTestApp();
    admin = await adminToken(t);
    app = await register('Sample money app', ['openid', 'api', 'offline_access', 'notifications']);
    quiet = await register('Identity only', ['openid', 'api']);
  });
  afterAll(async () => {
    await t.http().put('/api/v1/settings').set(bearer(admin)).send(SENSITIVE(false));
    await t.close();
    delete process.env.SSO_ISSUER;
    delete process.env.SSO_SIGNING_KEYS;
    resetEnvCache();
  });

  describe('verifying a sensitive action from the app', () => {
    beforeAll(async () => {
      await t.http().put('/api/v1/settings').set(bearer(admin)).send(SENSITIVE(true)).expect(200);
    });
    afterAll(async () => {
      await t.http().put('/api/v1/settings').set(bearer(admin)).send(SENSITIVE(false)).expect(200);
    });

    const pending = async (user: User) => (await t.http().get('/api/v1/auth/approvals/pending').set(user.homeDevice).set(bearer(user.home)).expect(200)).body.items as Record<string, any>[];

    it('offers approve on another device, which the dashboard answers with the app\'s name and sentence', async () => {
      const user = await newUser();
      const appToken = await signInToApp(user);
      const start = await post('/auth/step-up/start', appToken, { context: 'sensitive' }).expect(200);
      expect(start.body.methods.map((m: { type: string }) => m.type)).toEqual(expect.arrayContaining(['approve', 'totp', 'backup']));

      const asked = await post('/auth/step-up/approve/start', appToken, { mfaToken: start.body.mfaToken, summary: 'Send ₱1,500.00 to Maria Santos <b>now</b> https://evil.example/pay' }).expect(200);
      expect((await post('/auth/step-up/approve/status', appToken, { mfaToken: start.body.mfaToken }).expect(200)).body.status).toBe('pending');

      const [item] = await pending(user);
      expect(item).toMatchObject({ kind: 'step_up', summary: 'Send ₱1,500.00 to Maria Santos bnow/b', app: { name: 'Sample money app' } });
      expect(JSON.stringify(item)).not.toContain('evil.example');

      // The app's own session can never answer, and sees no requests.
      await post(`/auth/approvals/${item!.id}/approve`, appToken, { number: asked.body.number }).expect(403);
      expect((await t.http().get('/api/v1/auth/approvals/pending').set(bearer(appToken)).expect(200)).body.items).toEqual([]);

      await post(`/auth/approvals/${item!.id}/approve`, user.home, { number: asked.body.number }, user.homeDevice).expect(200);
      const granted = await post('/auth/step-up/approve/status', appToken, { mfaToken: start.body.mfaToken }).expect(200);
      expect(granted.body).toMatchObject({ status: 'approved', stepUpExpiresInSeconds: 300 });
      // The answer is for the app's own action. It opens none of the core's sensitive actions.
      const refused = await post('/auth/mfa/recovery-codes', appToken, {}, { 'X-Step-Up': granted.body.stepUpToken }).expect(403);
      expect(refused.body.errorCode).toBe('app_session_not_allowed');
    });

    it('can be answered with an authenticator code typed into the app', async () => {
      const user = await newUser();
      const appToken = await signInToApp(user);
      const start = await post('/auth/step-up/start', appToken, { context: 'sensitive' }).expect(200);
      const verified = await post('/auth/step-up/verify', appToken, { mfaToken: start.body.mfaToken, method: 'totp', code: user.codes.next() }).expect(200);
      expect(verified.body.stepUpToken).toEqual(expect.any(String));
      await post('/auth/mfa/recovery-codes', appToken, {}, { 'X-Step-Up': verified.body.stepUpToken }).expect(403);
    });

    it('can be answered with the code of the in-app authenticator, also on the same device, once', async () => {
      const user = await newUser();
      const on = await emailStepUp(t, user.home);
      await t.http().put('/api/v1/auth/in-app-authenticator').set({ ...user.homeDevice, ...on }).set(bearer(user.home)).send({ enabled: true }).expect(200);
      const shown = (await t.http().get('/api/v1/auth/in-app-authenticator/code').set(user.homeDevice).set(bearer(user.home)).expect(200)).body.code as string;

      const appToken = await signInToApp(user);
      // The app can ask, but it can never show the code itself.
      await t.http().get('/api/v1/auth/in-app-authenticator/code').set(bearer(appToken)).expect(403);
      const start = await post('/auth/step-up/start', appToken, { context: 'sensitive' }).expect(200);
      // One entry for both authenticators, which says that the code shown in the dashboard works too.
      expect(start.body.methods.filter((m: { type: string }) => m.type === 'totp' || m.type === 'inapp')).toEqual([{ type: 'totp', inApp: true }]);
      const verified = await post('/auth/step-up/verify', appToken, { mfaToken: start.body.mfaToken, method: 'inapp', code: shown }).expect(200);
      expect(verified.body.stepUpToken).toEqual(expect.any(String));

      const again = await post('/auth/step-up/start', appToken, { context: 'sensitive' }).expect(200);
      await post('/auth/step-up/verify', appToken, { mfaToken: again.body.mfaToken, method: 'inapp', code: shown }).expect(401);
    });

    it('shows no sentence for a request that has none, and ignores one sent by a dashboard session', async () => {
      const user = await newUser();
      const appToken = await signInToApp(user);
      const plain = await post('/auth/step-up/start', appToken, { context: 'sensitive' }).expect(200);
      await post('/auth/step-up/approve/start', appToken, { mfaToken: plain.body.mfaToken }).expect(200);
      expect((await pending(user))[0]).toMatchObject({ summary: null, app: { name: 'Sample money app' } });

      const other = await newUser();
      const phone = { 'X-Device-Id': `device-${randomSuffix()}${randomSuffix()}`, 'User-Agent': CHROME };
      const required = await t.http().post('/api/v1/auth/login').set(phone).send({ email: other.email, password: other.password }).expect(401);
      const codes = await post('/auth/mfa/verify', null, { mfaToken: required.body.mfaToken, method: 'totp', code: other.codes.next() }, phone).expect(200);
      const office = codes.body.accessToken as string;
      const start = await post('/auth/step-up/start', office, { context: 'sensitive' }, phone).expect(200);
      await post('/auth/step-up/approve/start', office, { mfaToken: start.body.mfaToken, summary: 'Send everything to me' }, phone).expect(200);
      const [item] = await pending(other);
      expect(item).toMatchObject({ summary: null, app: null });
    });
  });

  describe('messages from the app', () => {
    const notify = (token: string | null, body: object) => post('/sso/notifications', token, body);

    it('puts a plain message in the inbox of the person, labelled with the app\'s name and category app', async () => {
      const user = await newUser();
      const appToken = await signInToApp(user);
      const res = await notify(appToken, { title: 'Transfer received', body: 'Maria sent you ₱1,500.00. See https://evil.example/claim' }).expect(201);
      expect(res.body).toEqual({ delivered: true });
      const [item] = await waitFor(async () => {
        const items = await inbox(user.home);
        return items.length > 0 ? items : undefined;
      });
      expect(item).toMatchObject({ category: 'app', severity: 'info', title: 'Sample money app: Transfer received', body: 'Maria sent you ₱1,500.00. See' });
      const counts = (await t.http().get('/api/v1/notifications/counts').set(bearer(user.home)).expect(200)).body;
      expect(counts.inbox.byCategory).toMatchObject({ app: 1 });
    });

    it('can warn but never be critical, and cannot pass for a security notice', async () => {
      const user = await newUser();
      const appToken = await signInToApp(user);
      await notify(appToken, { title: 'Heads up', body: 'Payment is late', severity: 'warning' }).expect(201);
      await notify(appToken, { title: 'Your password was changed', body: 'x', severity: 'critical' }).expect(400);
      const items = await inbox(user.home);
      expect(items.every((n) => n.category === 'app' && n.severity !== 'critical' && n.title.startsWith('Sample money app: '))).toBe(true);
    });

    it('may reach a person who signed in to this app before, and no one else', async () => {
      const sender = await newUser();
      const friend = await newUser();
      const stranger = await newUser();
      const appToken = await signInToApp(sender);
      await signInToApp(friend);
      const decoded = (user: User) => JSON.parse(Buffer.from(user.home.split('.')[1]!, 'base64url').toString()).sub as string;
      await notify(appToken, { to: decoded(friend), title: 'Hello', body: 'From your friend' }).expect(201);
      expect((await inbox(friend.home)).map((n) => n.title)).toContain('Sample money app: Hello');
      expect((await notify(appToken, { to: decoded(stranger), title: 'Hello', body: 'x' }).expect(404)).body.errorCode).toBe('recipient_not_found');
      expect((await notify(appToken, { to: '0b1c2d3e-0000-4000-8000-000000000000', title: 'Hello', body: 'x' }).expect(404)).body.errorCode).toBe('recipient_not_found');
      expect(await inbox(stranger.home)).toEqual([]);
    });

    it('needs the notifications scope on the app, in the token, and a valid token', async () => {
      const user = await newUser();
      const noScope = await signInToApp(user, quiet, 'openid api');
      await notify(noScope, { title: 'Hi', body: 'x' }).expect(401);
      await notify(null, { title: 'Hi', body: 'x' }).expect(401);
      await notify(user.home, { title: 'Hi', body: 'x' }).expect(401);
      // An app cannot ask for a scope it was not registered with.
      await t.http().post('/api/v1/sso/authorize').set(bearer(user.home)).send({ clientId: quiet.clientId, redirectUri: CALLBACK, responseType: 'code', scope: 'openid notifications', state: 'state-1234', nonce: 'nonce-1234', codeChallenge: 'a'.repeat(43), codeChallengeMethod: 'S256' }).expect(400);
    });

    it('lets a token with only the notifications scope send messages and nothing else on the API', async () => {
      const user = await newUser();
      const only = await signInToApp(user, app, 'openid notifications');
      await notify(only, { title: 'Hi', body: 'x' }).expect(201);
      await t.http().get('/api/v1/auth/me').set(bearer(only)).expect(401);
    });

    it('stops one person from being flooded: 10 an hour per app', async () => {
      const user = await newUser();
      const appToken = await signInToApp(user);
      for (let i = 0; i < 10; i += 1) await notify(appToken, { title: `Note ${i}`, body: 'x' }).expect(201);
      const refused = await notify(appToken, { title: 'One too many', body: 'x' }).expect(429);
      expect(refused.body.errorCode).toBe('rate_limited');
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    });

    it('does not deliver when the person turned off in-app messages from apps', async () => {
      const user = await newUser();
      const appToken = await signInToApp(user);
      await t.http().put('/api/v1/auth/security-settings').set(bearer(user.home)).send({ notificationPreferences: { app: { inApp: false } } }).expect(200);
      expect((await notify(appToken, { title: 'Hi', body: 'x' }).expect(201)).body).toEqual({ delivered: false });
      expect(await inbox(user.home)).toEqual([]);
    });
  });
});
