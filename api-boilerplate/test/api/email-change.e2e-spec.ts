import { bearer, createTestApp, createUser, login, uniqueEmail, type TestApp } from '../app.js';
import { adminToken } from './helpers.js';
import { mailsTo, waitForMail } from './identity-helpers.js';

describe('email address change', () => {
  let t: TestApp;
  let admin: string;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
  });
  afterAll(() => t.close());

  const start = (token: string, email: string) => t.http().post('/api/v1/auth/email/change').set(bearer(token)).send({ email });
  const confirm = (token: string, email: string, code: string) => t.http().post('/api/v1/auth/email/change/verify').set(bearer(token)).send({ email, code });

  it('sends a code to the new address and switches the email once it is confirmed', async () => {
    const user = await createUser(t, admin);
    const session = await login(t, user.email, user.password);
    const next = uniqueEmail('changed');
    const since = new Date();

    const started = await start(session.accessToken, next.toUpperCase()).expect(200);
    expect(started.body).toMatchObject({ target: expect.stringContaining('@example.com') });
    expect(started.body.target).not.toContain(next);
    const code = String((await waitForMail(t, next, 'otp', since)).payload!.code);

    const done = await confirm(session.accessToken, next, code).expect(200);
    expect(done.body).toEqual({ email: next });

    const me = await t.http().get('/api/v1/auth/me').set(bearer(session.accessToken)).expect(200);
    expect(me.body.email).toBe(next);
    await login(t, next, user.password);
    await t.http().post('/api/v1/auth/login').send({ email: user.email, password: user.password }).expect(401);
    await waitForMail(t, user.email, 'mfa-changed', since);
  });

  it('refuses the current address and one that belongs to someone else', async () => {
    const user = await createUser(t, admin);
    const other = await createUser(t, admin);
    const session = await login(t, user.email, user.password);

    const same = await start(session.accessToken, user.email.toUpperCase()).expect(400);
    expect(same.body.message).toBe('This is already your email address.');
    const taken = await start(session.accessToken, other.email).expect(409);
    expect(taken.body.message).toBe('This email address cannot be used.');
    expect(await mailsTo(t, other.email, 'otp')).toHaveLength(0);
  });

  it('rejects a wrong code, and a code used for a different address', async () => {
    const user = await createUser(t, admin);
    const session = await login(t, user.email, user.password);
    const next = uniqueEmail('changed');
    const since = new Date();
    await start(session.accessToken, next).expect(200);
    const code = String((await waitForMail(t, next, 'otp', since)).payload!.code);

    const wrong = await confirm(session.accessToken, next, code === '000000' ? '111111' : '000000').expect(400);
    expect(wrong.body.errorCode).toBe('mfa_invalid');
    await confirm(session.accessToken, uniqueEmail('elsewhere'), code).expect(400);

    const me = await t.http().get('/api/v1/auth/me').set(bearer(session.accessToken)).expect(200);
    expect(me.body.email).toBe(user.email);
  });

  it('needs a signed-in user', async () => {
    await t.http().post('/api/v1/auth/email/change').send({ email: uniqueEmail() }).expect(401);
    await t.http().post('/api/v1/auth/email/change/verify').send({ email: uniqueEmail(), code: '123456' }).expect(401);
  });
});
