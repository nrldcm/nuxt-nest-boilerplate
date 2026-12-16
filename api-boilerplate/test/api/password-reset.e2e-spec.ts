import { bearer, createTestApp, createUser, login, STRONG_PASSWORD, uniqueEmail, type TestApp } from '../app.js';
import { adminToken } from './helpers.js';
import { mailsTo, tokenFromLink, waitForMail } from './identity-helpers.js';

const NEW_PASSWORD = 'Brand-New-Passw0rd!9';

describe('password reset', () => {
  let t: TestApp;
  let admin: string;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
  });
  afterAll(() => t.close());

  const forgot = (email: string) => t.http().post('/api/v1/auth/password/forgot').send({ email });
  const reset = (token: string, newPassword = NEW_PASSWORD) => t.http().post('/api/v1/auth/password/reset').send({ token, newPassword });
  const tryLogin = (email: string, password: string) => t.http().post('/api/v1/auth/login').send({ email, password });

  async function requestToken(email: string): Promise<string> {
    const since = new Date();
    await forgot(email).expect(202);
    return tokenFromLink(await waitForMail(t, email, 'password-reset', since));
  }

  it('answers 202 with the same body for known and unknown emails and mails only the known one', async () => {
    const user = await createUser(t, admin);
    const nobody = uniqueEmail('nobody');
    const known = await forgot(user.email).expect(202);
    const unknown = await forgot(nobody).expect(202);
    expect(unknown.body).toEqual(known.body);
    await waitForMail(t, user.email, 'password-reset');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await mailsTo(t, nobody, 'password-reset')).toHaveLength(0);
  });

  it('puts the token in the URL fragment', async () => {
    const user = await createUser(t, admin);
    await forgot(user.email).expect(202);
    const mail = await waitForMail(t, user.email, 'password-reset');
    const link = new URL(String(mail.payload?.link));
    expect(link.pathname).toBe('/reset-password');
    expect(link.search).toBe('');
    expect(link.hash).toMatch(/^#token=[A-Za-z0-9_-]{40,}$/);
  });

  it('sets a new password, signs every session out and sends the changed notice', async () => {
    const user = await createUser(t, admin);
    const session = await login(t, user.email, user.password);
    const token = await requestToken(user.email);
    await reset(token).expect(204);

    await tryLogin(user.email, user.password).expect(401);
    await tryLogin(user.email, NEW_PASSWORD).expect(200);
    await t.http().get('/api/v1/auth/me').set(bearer(session.accessToken)).expect(401);
    await t.http().post('/api/v1/auth/refresh').send({ refreshToken: session.refreshToken }).expect(401);
    await waitForMail(t, user.email, 'password-changed');
  });

  it('works once and rejects unknown tokens with the same error', async () => {
    const user = await createUser(t, admin);
    const token = await requestToken(user.email);
    await reset(token).expect(204);
    const reused = await reset(token, 'Another-Passw0rd!77').expect(400);
    const unknown = await reset('x'.repeat(43)).expect(400);
    expect(reused.body.errorCode).toBe('invalid_token');
    expect(unknown.body).toMatchObject({ errorCode: 'invalid_token', message: reused.body.message });
  });

  it('invalidates an earlier token when a newer one is requested', async () => {
    const user = await createUser(t, admin);
    const first = await requestToken(user.email);
    const second = await requestToken(user.email);
    await reset(first).expect(400);
    await reset(second).expect(204);
  });

  it('applies the password policy and keeps the token usable after a refusal', async () => {
    const user = await createUser(t, admin, { firstName: 'Annabel', lastName: 'Cruz' });
    const token = await requestToken(user.email);
    await reset(token, 'weak').expect(400);
    await reset(token, 'Annabel-Passw0rd!99').expect(409);
    await reset(token).expect(204);
  });

  it('does not issue tokens for suspended users', async () => {
    const user = await createUser(t, admin);
    await t.http().patch(`/api/v1/users/${user.id}/status`).set(bearer(admin)).send({ status: 'suspended' }).expect(200);
    await forgot(user.email).expect(202);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await mailsTo(t, user.email, 'password-reset')).toHaveLength(0);
  });

  it('keeps the account lockout cleared after a reset', async () => {
    const user = await createUser(t, admin, { password: STRONG_PASSWORD });
    for (let i = 0; i < 3; i++) await tryLogin(user.email, 'Wrong-Passw0rd!').expect(401);
    await reset(await requestToken(user.email)).expect(204);
    await tryLogin(user.email, NEW_PASSWORD).expect(200);
  });

  // The per-IP limit (10 an hour) lives in each app instance, so the tests that use many requests get their own.
  async function withFreshApp<T>(fn: (app: TestApp) => Promise<T>): Promise<T> {
    const fresh = await createTestApp();
    try {
      return await fn(fresh);
    } finally {
      await fresh.close();
    }
  }

  it('audits requests and resets against the user', async () => {
    const user = await createUser(t, admin);
    const since = new Date();
    // The token is written after the response, so the instance stays up until the mail exists.
    const mail = await withFreshApp(async (fresh) => {
      await fresh.http().post('/api/v1/auth/password/forgot').send({ email: user.email }).expect(202);
      return waitForMail(t, user.email, 'password-reset', since);
    });
    await reset(tokenFromLink(mail)).expect(204);
    const trail = await t.http().get('/api/v1/audit-trail').query({ resourceId: user.id, limit: 50 }).set(bearer(admin)).expect(200);
    const actions = (trail.body.items as { action: string }[]).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['auth:password-reset-request', 'auth:password-reset']));
  });

  it('drops a fourth request for the same email within the hour', async () => {
    const user = await createUser(t, admin);
    await withFreshApp(async (fresh) => {
      for (let i = 0; i < 5; i++) await fresh.http().post('/api/v1/auth/password/forgot').send({ email: user.email }).expect(202);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    });
    expect(await mailsTo(t, user.email, 'password-reset')).toHaveLength(3);
  });

  it('answers 429 with Retry-After beyond 10 requests per hour from one IP', async () => {
    const results = await withFreshApp(async (fresh) => {
      const out = [];
      for (let i = 0; i < 14; i++) out.push(await fresh.http().post('/api/v1/auth/password/forgot').send({ email: uniqueEmail('ip') }));
      return out;
    });
    const limited = results.filter((r) => r.status === 429);
    expect(limited.length).toBeGreaterThan(0);
    expect(Number(limited[0]!.headers['retry-after'])).toBeGreaterThan(0);
    expect(limited[0]!.body.errorCode).toBe('rate_limited');
  });
});
