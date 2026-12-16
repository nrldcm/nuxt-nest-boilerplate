import { ADMIN, bearer, createTestApp, login, type TestApp } from './app.js';

describe('smoke', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('serves liveness and readiness', async () => {
    await t.http().get('/api/health').expect(200, { status: 'ok' });
    await t.http().get('/api/health/ready').expect(200);
  });

  it('signs in the seeded super admin and reads its profile', async () => {
    const tokens = await login(t, ADMIN.email, ADMIN.password);
    const me = await t.http().get('/api/v1/auth/me').set(bearer(tokens.accessToken)).expect(200);
    expect(me.body.email).toBe(ADMIN.email);
    const users = await t.http().get('/api/v1/users').set(bearer(tokens.accessToken)).expect(200);
    expect(users.body.total).toBeGreaterThanOrEqual(1);
  });
});
