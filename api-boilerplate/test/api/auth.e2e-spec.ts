import {
  ADMIN,
  bearer,
  createTestApp,
  createUser,
  login,
  STRONG_PASSWORD,
  type TestApp,
} from '../app.js';
import { adminToken, TotpGenerator } from './helpers.js';
import { stepUpWithCode } from './identity-helpers.js';

describe('auth', () => {
  let t: TestApp;
  let admin: string;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
  });
  afterAll(() => t.close());

  const loginRequest = (body: Record<string, unknown>) =>
    t.http().post('/api/v1/auth/login').send(body);
  const refreshRequest = (refreshToken: string) =>
    t.http().post('/api/v1/auth/refresh').send({ refreshToken });
  const me = (token: string) =>
    t.http().get('/api/v1/auth/me').set(bearer(token));

  describe('login', () => {
    it('returns a bearer token pair', async () => {
      const res = await loginRequest(ADMIN).expect(200);
      expect(res.body).toMatchObject({
        tokenType: 'Bearer',
        accessToken: expect.any(String),
        refreshToken: expect.any(String),
      });
      expect(res.body.expiresIn).toBeGreaterThan(0);
    });

    it('normalizes the email', async () => {
      await loginRequest({
        email: `  ${ADMIN.email.toUpperCase()} `,
        password: ADMIN.password,
      }).expect(200);
    });

    it('answers a wrong password and an unknown email identically', async () => {
      const wrong = await loginRequest({
        email: ADMIN.email,
        password: 'Wrong-Passw0rd!',
      }).expect(401);
      const unknown = await loginRequest({
        email: 'nobody.here@example.com',
        password: 'Wrong-Passw0rd!',
      }).expect(401);
      expect(wrong.body.message).toBe('Invalid email or password');
      expect(unknown.body.message).toBe(wrong.body.message);
    });

    it('rejects unknown body fields', async () => {
      await loginRequest({ ...ADMIN, remember: true }).expect(400);
    });

    it('locks the account after repeated failures until an admin unlocks it', async () => {
      const user = await createUser(t, admin);
      for (let i = 0; i < 3; i++)
        await loginRequest({
          email: user.email,
          password: 'Wrong-Passw0rd!',
        }).expect(401);
      await loginRequest({ email: user.email, password: user.password }).expect(
        401,
      );
      const locked = await t
        .http()
        .get(`/api/v1/users/${user.id}`)
        .set(bearer(admin))
        .expect(200);
      expect(locked.body.locked).toBe(true);

      const unlocked = await t
        .http()
        .post(`/api/v1/users/${user.id}/unlock`)
        .set(bearer(admin))
        .expect(200);
      expect(unlocked.body.locked).toBe(false);
      await login(t, user.email, user.password);
    });

    it('refuses suspended users and their existing tokens', async () => {
      const user = await createUser(t, admin);
      const tokens = await login(t, user.email, user.password);
      await t
        .http()
        .patch(`/api/v1/users/${user.id}/status`)
        .set(bearer(admin))
        .send({ status: 'suspended' })
        .expect(200);
      await loginRequest({ email: user.email, password: user.password }).expect(
        401,
      );
      await me(tokens.accessToken).expect(401);
      await refreshRequest(tokens.refreshToken).expect(401);

      await t
        .http()
        .patch(`/api/v1/users/${user.id}/status`)
        .set(bearer(admin))
        .send({ status: 'active' })
        .expect(200);
      const fresh = await login(t, user.email, user.password);
      await me(fresh.accessToken).expect(200);
    });
  });

  describe('bearer tokens', () => {
    it('challenges a missing token with WWW-Authenticate', async () => {
      const res = await t.http().get('/api/v1/auth/me').expect(401);
      expect(res.headers['www-authenticate']).toMatch(/^Bearer/);
      expect(res.body).toMatchObject({ statusCode: 401 });
    });

    it('rejects a forged token', async () => {
      const res = await me(
        'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl',
      ).expect(401);
      expect(res.headers['www-authenticate']).toMatch(/^Bearer/);
    });

    it('rejects a token signed with another algorithm', async () => {
      const header = Buffer.from(
        JSON.stringify({ alg: 'none', typ: 'at+jwt' }),
      ).toString('base64url');
      const payload = Buffer.from(
        JSON.stringify({ sub: 'x', iat: Math.floor(Date.now() / 1000) }),
      ).toString('base64url');
      await me(`${header}.${payload}.`).expect(401);
    });
  });

  describe('refresh tokens', () => {
    it('rotates the refresh token', async () => {
      const user = await createUser(t, admin);
      const first = await login(t, user.email, user.password);
      const second = (await refreshRequest(first.refreshToken).expect(200))
        .body;
      expect(second.refreshToken).not.toBe(first.refreshToken);
      await me(second.accessToken).expect(200);
    });

    it('revokes the whole family when a used refresh token is replayed', async () => {
      const user = await createUser(t, admin);
      const first = await login(t, user.email, user.password);
      const second = (await refreshRequest(first.refreshToken).expect(200))
        .body;
      await refreshRequest(first.refreshToken).expect(401);
      await refreshRequest(second.refreshToken).expect(401);
    });

    it('rejects garbage refresh tokens', async () => {
      await refreshRequest('not-a-real-token').expect(401);
    });
  });

  describe('sign out', () => {
    it('logout revokes the refresh token and is always 204', async () => {
      const user = await createUser(t, admin);
      const tokens = await login(t, user.email, user.password);
      await t
        .http()
        .post('/api/v1/auth/logout')
        .send({ refreshToken: tokens.refreshToken })
        .expect(204);
      await refreshRequest(tokens.refreshToken).expect(401);
      await t
        .http()
        .post('/api/v1/auth/logout')
        .send({ refreshToken: 'unknown' })
        .expect(204);
    });

    it('logout-all ends every session at once, and a new sign-in works immediately', async () => {
      const user = await createUser(t, admin);
      const a = await login(t, user.email, user.password);
      const b = await login(t, user.email, user.password);
      await t
        .http()
        .post('/api/v1/auth/logout-all')
        .set(bearer(a.accessToken))
        .expect(204);
      await me(a.accessToken).expect(401);
      await me(b.accessToken).expect(401);
      await refreshRequest(b.refreshToken).expect(401);

      const fresh = await login(t, user.email, user.password);
      await me(fresh.accessToken).expect(200);
    });
  });

  describe('change password', () => {
    it('refuses a wrong current password', async () => {
      const user = await createUser(t, admin);
      const tokens = await login(t, user.email, user.password);
      await t
        .http()
        .post('/api/v1/auth/change-password')
        .set(bearer(tokens.accessToken))
        .send({
          currentPassword: 'Wrong-Passw0rd!',
          newPassword: 'An0ther!Passw0rd-q',
        })
        .expect(400);
    });

    it('refuses weak passwords, the same password and passwords containing the name', async () => {
      const user = await createUser(t, admin, { firstName: 'Rosalind' });
      const tokens = await login(t, user.email, user.password);
      const change = (newPassword: string) =>
        t
          .http()
          .post('/api/v1/auth/change-password')
          .set(bearer(tokens.accessToken))
          .send({ currentPassword: user.password, newPassword });
      await change('short').expect(400);
      await change(user.password).expect(400);
      await change('Rosalind-Passw0rd!').expect(409);
    });

    it('changes the password and ends every session', async () => {
      const user = await createUser(t, admin);
      const tokens = await login(t, user.email, user.password);
      const newPassword = 'An0ther!Passw0rd-q';
      await t
        .http()
        .post('/api/v1/auth/change-password')
        .set(bearer(tokens.accessToken))
        .send({ currentPassword: user.password, newPassword })
        .expect(204);
      await me(tokens.accessToken).expect(401);
      await refreshRequest(tokens.refreshToken).expect(401);
      await loginRequest({ email: user.email, password: user.password }).expect(
        401,
      );
      const fresh = await login(t, user.email, newPassword);
      await me(fresh.accessToken).expect(200);
    });
  });

  describe('MFA', () => {
    it('enrolls TOTP, asks for it at login, accepts backup codes once and can be disabled', async () => {
      const user = await createUser(t, admin, { password: STRONG_PASSWORD });
      const plain = await login(t, user.email, user.password);
      const status = await t.http().get('/api/v1/auth/mfa').set(bearer(plain.accessToken)).expect(200);
      expect(status.body).toEqual({ enabled: false, recoveryCodesRemaining: 0 });

      const enrollment = (await t.http().post('/api/v1/auth/mfa/enroll').set(bearer(plain.accessToken)).expect(201)).body;
      expect(enrollment.uri).toMatch(/^otpauth:\/\/totp\//);
      expect(new URL(enrollment.uri).searchParams.get('secret')).toBe(enrollment.secret);
      const codes = new TotpGenerator(enrollment.secret);

      await t.http().post('/api/v1/auth/mfa/confirm').set(bearer(plain.accessToken)).send({ code: codes.wrong() }).expect(400);
      const confirmed = await t.http().post('/api/v1/auth/mfa/confirm').set(bearer(plain.accessToken)).send({ code: codes.next() }).expect(200);
      const recoveryCodes = confirmed.body.recoveryCodes as string[];
      expect(recoveryCodes.length).toBeGreaterThan(0);
      const enabled = await t.http().get('/api/v1/auth/mfa').set(bearer(plain.accessToken)).expect(200);
      expect(enabled.body).toEqual({ enabled: true, recoveryCodesRemaining: recoveryCodes.length });

      const required = await loginRequest({ email: user.email, password: user.password }).expect(401);
      expect(required.body.errorCode).toBe('mfa_required');
      expect(required.body.methods.map((m: { type: string }) => m.type)).toEqual(expect.arrayContaining(['totp', 'backup']));
      await loginRequest({ email: user.email, password: user.password, mfaCode: '123456' }).expect(400);

      const wrongTry = await loginRequest({ email: user.email, password: user.password }).expect(401);
      await t.http().post('/api/v1/auth/mfa/verify').send({ mfaToken: wrongTry.body.mfaToken, method: 'totp', code: codes.wrong() }).expect(401);

      const verify = async (method: string, code: string) => {
        const first = await loginRequest({ email: user.email, password: user.password }).expect(401);
        return t.http().post('/api/v1/auth/mfa/verify').send({ mfaToken: first.body.mfaToken, method, code });
      };
      const verifiedResponse = await verify('totp', codes.next());
      expect(verifiedResponse.status).toBe(200);
      const verifiedTokens = verifiedResponse.body;
      const profile = await me(verifiedTokens.accessToken).expect(200);
      expect(profile.body).toMatchObject({ mfaEnabled: true, mfaVerified: true });

      const regenerated = await t
        .http()
        .post('/api/v1/auth/mfa/recovery-codes')
        .set(bearer(verifiedTokens.accessToken))
        .set(await stepUpWithCode(t, verifiedTokens.accessToken, 'backup', recoveryCodes[0]!))
        .expect(200);
      const fresh = regenerated.body.recoveryCodes as string[];
      expect((await verify('backup', recoveryCodes[1]!)).status).toBe(401);
      const viaBackup = await verify('backup', fresh[0]!);
      expect(viaBackup.status).toBe(200);
      await me(viaBackup.body.accessToken).expect(200);
      expect((await verify('backup', fresh[0]!)).status).toBe(401);

      await t.http().post('/api/v1/auth/mfa/recovery-codes').set(bearer(verifiedTokens.accessToken)).expect(403);
      await t.http().delete('/api/v1/auth/mfa').set(bearer(verifiedTokens.accessToken)).expect(403);
      await t
        .http()
        .delete('/api/v1/auth/mfa')
        .set(bearer(verifiedTokens.accessToken))
        .set(await stepUpWithCode(t, verifiedTokens.accessToken, 'backup', fresh[1]!))
        .expect(204);
      await login(t, user.email, user.password);
    });
  });

  describe('me', () => {
    it('returns the profile with roles and effective grants', async () => {
      const res = await me(admin).expect(200);
      expect(res.body).toMatchObject({
        email: ADMIN.email,
        isSuperAdmin: true,
        level: 1000,
        mfaVerified: false,
        emailVerified: expect.any(Boolean),
        phone: null,
      });
      expect(res.body.grants).toContainEqual(
        expect.objectContaining({ permission: '*', role: 'super_admin' }),
      );
    });
  });
});
