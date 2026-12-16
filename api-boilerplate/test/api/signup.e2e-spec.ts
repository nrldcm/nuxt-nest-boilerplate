import { ADMIN, bearer, createTestApp, roleId, STRONG_PASSWORD, uniqueEmail, type TestApp } from '../app.js';
import { adminToken, userWithGrants, userWithRole } from './helpers.js';
import { mailsTo, tokenFromLink, waitForMail } from './identity-helpers.js';

describe('sign-up with admin approval', () => {
  let t: TestApp;
  let admin: string;
  let userRole: string;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    userRole = await roleId(t, admin, 'user');
  });
  afterAll(() => t.close());

  const signup = (email: string, extra: Record<string, unknown> = {}) =>
    t.http().post('/api/v1/auth/signup').send({ email, password: STRONG_PASSWORD, firstName: 'Sign', lastName: 'Up', ...extra });
  const login = (email: string, password = STRONG_PASSWORD) => t.http().post('/api/v1/auth/login').send({ email, password });

  /** The per-IP sign-up limit (10 an hour) is per app instance; `app` lets a test use a fresh one. */
  async function verifiedSignup(app: TestApp = t): Promise<{ id: string; email: string }> {
    const email = uniqueEmail('signup');
    await app.http().post('/api/v1/auth/signup').send({ email, password: STRONG_PASSWORD, firstName: 'Sign', lastName: 'Up' }).expect(202);
    const mail = await waitForMail(t, email, 'verify-email');
    await t.http().post('/api/v1/auth/email/verify').send({ token: tokenFromLink(mail) }).expect((res) => expect([200, 204]).toContain(res.status));
    const page = await t.http().get('/api/v1/users').query({ status: 'pending', search: email }).set(bearer(admin)).expect(200);
    return { id: page.body.items[0].id as string, email };
  }

  it('answers 202 with the same body for new and existing emails and mails the owner of an existing one', async () => {
    const fresh = uniqueEmail('signup');
    const first = await signup(fresh).expect(202);
    const again = await signup(fresh).expect(202);
    const existing = await signup(ADMIN.email).expect(202);
    expect(first.body).toEqual({ message: 'Check your email' });
    expect(again.body).toEqual(first.body);
    expect(existing.body).toEqual(first.body);
    await waitForMail(t, fresh, 'signup-duplicate');
    await waitForMail(t, ADMIN.email, 'signup-duplicate');
    expect(await mailsTo(t, fresh, 'verify-email')).toHaveLength(1);
  });

  it('creates a pending user without roles, which cannot sign in and is told apart from nobody', async () => {
    const email = uniqueEmail('signup');
    await signup(email).expect(202);
    const page = await t.http().get('/api/v1/users').query({ status: 'pending', search: email }).set(bearer(admin)).expect(200);
    expect(page.body.items).toHaveLength(1);
    expect(page.body.items[0]).toMatchObject({ email, status: 'pending', roles: [] });

    const pending = await login(email).expect(401);
    const unknown = await login(uniqueEmail('nobody')).expect(401);
    expect(pending.body.message).toBe('Invalid email or password');
    expect(pending.body.message).toBe(unknown.body.message);
  });

  it('validates the body and rejects weak passwords', async () => {
    await signup(uniqueEmail('signup'), { password: 'weak' }).expect(400);
    await signup(uniqueEmail('signup'), { phone: '0917' }).expect(400);
    await signup(uniqueEmail('signup'), { roleIds: ['x'] }).expect(400);
  });

  it('notifies admins who can approve once the email is verified, then approves with roles', async () => {
    const before = new Date();
    const { id, email } = await verifiedSignup();
    await waitForMail(t, ADMIN.email, 'signup-received-admin', before);

    const approved = await t
      .http()
      .post(`/api/v1/users/${id}/approve`)
      .set(bearer(admin))
      .send({ roleIds: [userRole], department: 'sales' })
      .expect(200);
    expect(approved.body).toMatchObject({ id, status: 'active', department: 'sales', roles: [{ name: 'user' }] });
    await waitForMail(t, email, 'account-approved');
    await login(email).expect(200);
    await t.http().post(`/api/v1/users/${id}/approve`).set(bearer(admin)).send({ roleIds: [userRole] }).expect(409);
  });

  it('refuses to approve an unverified email', async () => {
    const email = uniqueEmail('signup');
    await signup(email).expect(202);
    const page = await t.http().get('/api/v1/users').query({ status: 'pending', search: email }).set(bearer(admin)).expect(200);
    const res = await t
      .http()
      .post(`/api/v1/users/${page.body.items[0].id}/approve`)
      .set(bearer(admin))
      .send({ roleIds: [userRole] })
      .expect(409);
    expect(res.body.errorCode).toBe('email_not_verified');
  });

  it('rejects a sign-up: soft-deletes, emails the applicant and frees the address', async () => {
    const { id, email } = await verifiedSignup();
    await t.http().post(`/api/v1/users/${id}/reject`).set(bearer(admin)).send({ reason: 'Not a customer' }).expect(204);
    const mail = await waitForMail(t, email, 'account-rejected');
    expect(mail.payload).toMatchObject({ reason: 'Not a customer' });
    await t.http().get(`/api/v1/users/${id}`).set(bearer(admin)).expect(404);
    await login(email).expect(401);
    await signup(email).expect(202);
    await t.http().post(`/api/v1/users/${id}/reject`).set(bearer(admin)).send({}).expect(404);
  });

  it('keeps approval and rejection behind users:approve', async () => {
    const { id } = await verifiedSignup();
    const manager = await userWithRole(t, admin, 'manager');
    await t.http().post(`/api/v1/users/${id}/approve`).set(bearer(manager.token)).send({ roleIds: [userRole] }).expect(403);
    await t.http().post(`/api/v1/users/${id}/reject`).set(bearer(manager.token)).send({}).expect(403);
    await t.http().post(`/api/v1/users/${id}/approve`).send({ roleIds: [userRole] }).expect(401);
  });

  it('blocks escalation: roles at or above the approver, or with grants the approver lacks', async () => {
    const { id } = await verifiedSignup();
    const approver = await userWithGrants(t, admin, {
      level: 400,
      grants: [{ permission: 'users:approve' }, { permission: 'users:read' }],
    });
    const auditorRole = await roleId(t, admin, 'auditor');
    const adminRole = await roleId(t, admin, 'admin');
    await t.http().post(`/api/v1/users/${id}/approve`).set(bearer(approver.token)).send({ roleIds: [adminRole] }).expect(403);
    await t.http().post(`/api/v1/users/${id}/approve`).set(bearer(approver.token)).send({ roleIds: [auditorRole] }).expect(403);
    const page = await t.http().get(`/api/v1/users/${id}`).set(bearer(admin)).expect(200);
    expect(page.body.status).toBe('pending');
  });

  it('records the security events in the audit trail', async () => {
    const fresh = await createTestApp();
    const { id } = await verifiedSignup(fresh).finally(() => fresh.close());
    await t.http().post(`/api/v1/users/${id}/approve`).set(bearer(admin)).send({ roleIds: [userRole] }).expect(200);
    const trail = await t.http().get('/api/v1/audit-trail').query({ resourceId: id, limit: 50 }).set(bearer(admin)).expect(200);
    const actions = (trail.body.items as { action: string }[]).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['users:signup', 'users:approve']));
  });
});
