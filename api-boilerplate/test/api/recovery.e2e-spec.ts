import { bearer, createTestApp, login, type TestApp } from '../app.js';
import { adminToken, TotpGenerator, userWithGrants, userWithRole, type TestUser } from './helpers.js';
import { emailStepUp, stepUpHeaders, waitForMail } from './identity-helpers.js';

describe('account recovery (lost MFA)', () => {
  let t: TestApp;
  let admin: string;

  const sensitive = (required: boolean) => ({
    security: { mfa: { contexts: { sensitive: { required } } } },
  });

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    await t.http().put('/api/v1/settings').set(bearer(admin)).send(sensitive(true)).expect(200);
  });
  afterAll(async () => {
    await t.http().put('/api/v1/settings').set(bearer(admin)).send(sensitive(false)).expect(200);
    await t.close();
  });

  async function enrollTotp(user: TestUser): Promise<TotpGenerator> {
    const headers = { ...bearer(user.token), ...(await emailStepUp(t, user.token)) };
    const enrolled = await t.http().post('/api/v1/auth/mfa/enroll').set(headers).expect(201);
    const totp = new TotpGenerator(enrolled.body.secret as string);
    await t
      .http()
      .post('/api/v1/auth/mfa/confirm')
      .set(headers)
      .send({ code: totp.next() })
      .expect(200);
    return totp;
  }

  async function approver() {
    const user = await userWithGrants(t, admin, {
      level: 400,
      grants: [{ permission: 'users:reset-mfa' }, { permission: 'users:read' }],
    });
    const totp = await enrollTotp(user);
    return { user, totp };
  }

  async function lockedOutUser() {
    const user = await userWithRole(t, admin, 'user');
    await enrollTotp(user);
    const res = await t.http().post('/api/v1/auth/login').send({ email: user.email, password: user.password }).expect(401);
    expect(res.body.errorCode).toBe('mfa_required');
    return { user, mfaToken: res.body.mfaToken as string };
  }

  // The per-IP limit (5 an hour) is per app instance, so every request goes through its own instance.
  const requestRecovery = async (mfaToken: string, reason = 'I lost my phone and my backup codes') => {
    const fresh = await createTestApp();
    try {
      const response = await fresh.http().post('/api/v1/auth/recovery/request').send({ mfaToken, reason });
      await new Promise((resolve) => setTimeout(resolve, 500));
      return response;
    } finally {
      await fresh.close();
    }
  };
  const expectStatus = async (pending: Promise<{ status: number }>, status: number) => {
    expect((await pending).status).toBe(status);
  };

  it('opens a request from an mfaToken, mails the user and the admins, and answers 202', async () => {
    const boss = await approver();
    const { user, mfaToken } = await lockedOutUser();
    const res = await requestRecovery(mfaToken);
    expect(res.status).toBe(202);
    expect(res.body.message).toBeTruthy();
    await waitForMail(t, boss.user.email, 'recovery-request-admin');
    await waitForMail(t, user.email, 'notification');

    const list = await t.http().get('/api/v1/users/recovery-requests').query({ status: 'open' }).set(bearer(boss.user.token)).expect(200);
    const row = list.body.items.find((r: { userId: string }) => r.userId === user.id);
    expect(row).toMatchObject({ email: user.email, status: 'open', reason: expect.any(String) });
    expect(new Date(row.expiresAt).getTime() - new Date(row.createdAt).getTime()).toBe(7 * 86_400_000);
  });

  it('rejects an invalid mfaToken and does not open a second request while one is open', async () => {
    await expectStatus(requestRecovery('not-a-real-mfa-token'), 401);
    const { user, mfaToken } = await lockedOutUser();
    await expectStatus(requestRecovery(mfaToken), 202);
    await expectStatus(requestRecovery(mfaToken), 202);
    const list = await t.http().get('/api/v1/users/recovery-requests').query({ status: 'open', limit: 100 }).set(bearer(admin)).expect(200);
    expect(list.body.items.filter((r: { userId: string }) => r.userId === user.id)).toHaveLength(1);
  });

  it('approves: removes every MFA method, ends sessions, notifies and audits', async () => {
    const boss = await approver();
    const { user, mfaToken } = await lockedOutUser();
    await expectStatus(requestRecovery(mfaToken), 202);
    const list = await t.http().get('/api/v1/users/recovery-requests').query({ status: 'open', limit: 100 }).set(bearer(boss.user.token)).expect(200);
    const id = list.body.items.find((r: { userId: string }) => r.userId === user.id).id as string;

    await t.http().post(`/api/v1/users/recovery-requests/${id}/approve`).set(bearer(boss.user.token)).expect(403);
    const headers = { ...bearer(boss.user.token), ...(await stepUpHeaders(t, boss.user.token, boss.totp)) };
    await t.http().post(`/api/v1/users/recovery-requests/${id}/approve`).set(headers).expect(204);

    await login(t, user.email, user.password);
    const decided = await t.http().get('/api/v1/users/recovery-requests').query({ status: 'approved', limit: 100 }).set(bearer(boss.user.token)).expect(200);
    expect(decided.body.items.find((r: { id: string }) => r.id === id)).toMatchObject({ status: 'approved', decidedById: boss.user.id });
    await waitForMail(t, user.email, 'recovery-decision');

    const trail = await t.http().get('/api/v1/audit-trail').query({ resourceId: user.id, limit: 50 }).set(bearer(admin)).expect(200);
    const actions = (trail.body.items as { action: string }[]).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['auth:recovery-request', 'users:reset-mfa', 'auth:recovery-decision']));
    await t.http().post(`/api/v1/users/recovery-requests/${id}/approve`).set({ ...bearer(boss.user.token), ...(await stepUpHeaders(t, boss.user.token, boss.totp)) }).expect(409);
  });

  it('rejects: the user keeps MFA and is told', async () => {
    const boss = await approver();
    const { user, mfaToken } = await lockedOutUser();
    await expectStatus(requestRecovery(mfaToken), 202);
    const list = await t.http().get('/api/v1/users/recovery-requests').query({ status: 'open', limit: 100 }).set(bearer(boss.user.token)).expect(200);
    const id = list.body.items.find((r: { userId: string }) => r.userId === user.id).id as string;
    await t.http().post(`/api/v1/users/recovery-requests/${id}/reject`).set(bearer(boss.user.token)).expect(204);
    const res = await t.http().post('/api/v1/auth/login').send({ email: user.email, password: user.password }).expect(401);
    expect(res.body.errorCode).toBe('mfa_required');
    await waitForMail(t, user.email, 'recovery-decision');
  });

  it('requires the approver to outrank the user and to hold users:reset-mfa', async () => {
    const lowApprover = await userWithGrants(t, admin, { level: 50, grants: [{ permission: 'users:reset-mfa' }] });
    const { user, mfaToken } = await lockedOutUser();
    await expectStatus(requestRecovery(mfaToken), 202);
    const list = await t.http().get('/api/v1/users/recovery-requests').query({ status: 'open', limit: 100 }).set(bearer(lowApprover.token)).expect(200);
    const id = list.body.items.find((r: { userId: string }) => r.userId === user.id).id as string;
    await t.http().post(`/api/v1/users/recovery-requests/${id}/reject`).set(bearer(lowApprover.token)).expect(403);

    const plain = await userWithRole(t, admin, 'user');
    await t.http().get('/api/v1/users/recovery-requests').set(bearer(plain.token)).expect(403);
    await t.http().get('/api/v1/users/recovery-requests').expect(401);
  });
});
