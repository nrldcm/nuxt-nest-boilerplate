import { DataSource } from 'typeorm';
import { AuditRetentionService } from '../../dist/audit/audit-retention.service.js';
import { AuditTrailEntity } from '../../dist/audit/entities/audit-trail.entity.js';
import { bearer, createTestApp, createUser, roleId, type TestApp } from '../app.js';
import { adminId, adminToken, randomSuffix, TotpGenerator, userWithGrants, userWithRole, type TestUser } from './helpers.js';
import { newId } from '../../dist/database/columns.js';
import { emailStepUp } from './identity-helpers.js';

interface Change {
  field: string;
  label: string;
  from: string | null;
  to: string | null;
  secret: boolean;
}
interface Entry {
  id: string;
  summary: string;
  action: string;
  actionLabel: string;
  actor: { id: string | null; name: string };
  target: { type: string; typeLabel: string; id: string | null; label: string } | null;
  changes: Change[];
  at: string;
  ip: string | null;
  device: string | null;
  outcome: string;
}

const POLICY = (required: boolean) => ({
  security: {
    mfa: {
      contexts: { login: { required: false }, sensitive: { required } },
      rememberDeviceDays: 30,
    },
  },
});
const DAY = 24 * 60 * 60 * 1000;

describe('readable audit trail and retention', () => {
  let t: TestApp;
  let admin: string;
  let adminName: string;
  let auditor: TestUser;
  let plain: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    const me = await t.http().get('/api/v1/auth/me').set(bearer(admin)).expect(200);
    adminName = `${me.body.firstName} ${me.body.lastName}`.trim();
    auditor = await userWithRole(t, admin, 'auditor');
    plain = await userWithRole(t, admin, 'user');
  });
  afterAll(async () => {
    await t.http().put('/api/v1/settings').set(bearer(admin)).send(POLICY(false));
    await t.http().put('/api/v1/settings/retention').set(bearer(admin)).send({ auditTrailDays: 365, auditLogsDays: 90 });
    await t.close();
  });

  const changes = (token: string, query: Record<string, string | number> = {}) => t.http().get('/api/v1/audit-trail/changes').query(query).set(bearer(token));
  const patch = (id: string, body: object) => t.http().patch(`/api/v1/users/${id}`).set(bearer(admin)).send(body);

  describe('GET /audit-trail/changes', () => {
    it('reads like a sentence: who did it, to whom, and the before and after of every changed field', async () => {
      const marker = randomSuffix();
      const user = await createUser(t, admin, { firstName: 'Maria', lastName: `Santos${marker}`, department: 'sales' });
      await patch(user.id, { department: 'marketing' }).expect(200);

      const res = await changes(auditor.token, { personId: user.id }).expect(200);
      const update = (res.body.items as Entry[]).find((e) => e.action === 'users:update')!;
      expect(update.summary).toBe(`${adminName} updated Maria Santos${marker}'s account: Department Sales → Marketing`);
      expect(update.actor).toEqual({ id: await adminId(t, admin), name: adminName });
      expect(update.target).toEqual({ type: 'users', typeLabel: 'Account', id: user.id, label: `Maria Santos${marker} (${user.email})` });
      expect(update.changes).toEqual([{ field: 'department', label: 'Department', from: 'Sales', to: 'Marketing', secret: false }]);
      expect(update).toMatchObject({ outcome: 'success', actionLabel: 'Account updated', ip: expect.any(String) });
      expect(new Date(update.at).getTime()).toBeGreaterThan(Date.now() - 60_000);
      expect(res.body).toMatchObject({ page: 1, limit: 20, total: expect.any(Number), totalPages: expect.any(Number) });
      const created = (res.body.items as Entry[]).find((e) => e.action === 'users:create')!;
      expect(created.summary).toContain('created Maria');
    });

    it('keeps the entry readable after the person is renamed and deleted', async () => {
      const user = await createUser(t, admin, { firstName: 'Pedro', lastName: 'Penduko' });
      await patch(user.id, { lastName: 'Reyes' }).expect(200);
      await t.http().delete(`/api/v1/users/${user.id}`).set(bearer(admin)).expect(204);
      const res = await changes(auditor.token, { personId: user.id, action: 'users:update' }).expect(200);
      const [entry] = res.body.items as Entry[];
      expect(entry!.target!.label).toBe(`Pedro Penduko (${user.email})`);
      expect(entry!.summary).toBe(`${adminName} updated Pedro Penduko's account: Last name Penduko → Reyes`);
      const deleted = await changes(auditor.token, { personId: user.id, action: 'users:delete' }).expect(200);
      expect((deleted.body.items as Entry[])[0]!.summary).toBe(`${adminName} deleted Pedro Reyes's account: Status Active → Deleted`);
    });

    it('shows status and role changes in plain words, with role names and not ids', async () => {
      const user = await createUser(t, admin, { firstName: 'Ana', lastName: 'Reyes' });
      await t.http().patch(`/api/v1/users/${user.id}/status`).set(bearer(admin)).send({ status: 'suspended' }).expect(200);
      const auditorRole = await roleId(t, admin, 'auditor');
      await t.http().put(`/api/v1/users/${user.id}/roles`).set(bearer(admin)).send({ roleIds: [auditorRole] }).expect(200);
      const res = await changes(auditor.token, { personId: user.id }).expect(200);
      const status = (res.body.items as Entry[]).find((e) => e.action === 'users:manage-status')!;
      expect(status.summary).toContain('Status Active → Suspended');
      const roles = (res.body.items as Entry[]).find((e) => e.action === 'users:assign-roles')!;
      expect(roles.changes).toEqual([{ field: 'roles', label: 'Roles', from: 'User', to: 'Auditor', secret: false }]);
      expect(JSON.stringify(res.body)).not.toContain(auditorRole);
    });

    it('says that a password was reset, and never shows it', async () => {
      const user = await createUser(t, admin, { firstName: 'Luz', lastName: 'Cruz' });
      await t.http().post(`/api/v1/users/${user.id}/reset-password`).set(bearer(admin)).send({ newPassword: 'Brand-New-Passw0rd!91' }).expect(204);
      const res = await changes(auditor.token, { personId: user.id, action: 'users:reset-password' }).expect(200);
      const [entry] = res.body.items as Entry[];
      expect(entry!.changes).toEqual([{ field: 'password', label: 'Password', from: null, to: null, secret: true }]);
      expect(entry!.summary).toMatch(/set a new password for Luz Cruz: Password changed$/);
      expect(JSON.stringify(res.body)).not.toContain('Brand-New-Passw0rd');
      expect(JSON.stringify(res.body)).not.toMatch(/scrypt|\$2[aby]\$/);
    });

    it('reads role and setting changes, with the permissions in plain words', async () => {
      const role = await t
        .http()
        .post('/api/v1/roles')
        .set(bearer(admin))
        .send({ name: `helpdesk-${randomSuffix()}`, level: 120, grants: [{ permission: 'users:read' }] })
        .expect(201);
      await t.http().put(`/api/v1/roles/${role.body.id}/grants`).set(bearer(admin)).send({ grants: [{ permission: 'roles:read' }] }).expect(200);
      const res = await changes(auditor.token, { type: 'roles', action: 'roles:update-grants' }).expect(200);
      const entry = (res.body.items as Entry[]).find((e) => e.target?.id === role.body.id)!;
      expect(entry.changes).toEqual([{ field: 'permissions', label: 'What the role can do', from: 'View users', to: 'View roles', secret: false }]);
      expect(entry.target!.typeLabel).toBe('Role');
      expect(JSON.stringify(res.body)).not.toContain('users:read');

      await t.http().put('/api/v1/settings').set(bearer(admin)).send({ signup: { requireApproval: false } }).expect(200);
      await t.http().put('/api/v1/settings').set(bearer(admin)).send({ signup: { requireApproval: true } }).expect(200);
      const settings = await changes(auditor.token, { type: 'settings', action: 'settings:update' }).expect(200);
      const first = (settings.body.items as Entry[]).find((e) => e.target?.label === 'Sign-up settings')!;
      expect(first.changes).toEqual([{ field: 'signup.requireApproval', label: 'Approval needed for new accounts', from: 'No', to: 'Yes', secret: false }]);
    });

    it('filters by person, type, action, outcome and date, and pages', async () => {
      const user = await createUser(t, admin, { firstName: 'Zed', lastName: `Filter${randomSuffix()}` });
      await patch(user.id, { department: 'ops' }).expect(200);
      await patch(user.id, { department: 'finance' }).expect(200);

      const byName = await changes(auditor.token, { person: user.email.split('@')[0]! }).expect(200);
      expect(byName.body.total).toBeGreaterThanOrEqual(3);
      expect((byName.body.items as Entry[]).every((e) => e.target?.id === user.id)).toBe(true);
      const byActor = await changes(auditor.token, { personId: await adminId(t, admin), action: 'users:update', limit: 1 }).expect(200);
      expect((byActor.body.items as Entry[]).every((e) => e.actor.name === adminName && e.action === 'users:update')).toBe(true);
      await changes(auditor.token, { person: 'nobody-with-this-name-xyz' }).expect(200).expect((r) => expect(r.body.total).toBe(0));

      const page1 = await changes(auditor.token, { personId: user.id, limit: 1, page: 1 }).expect(200);
      const page2 = await changes(auditor.token, { personId: user.id, limit: 1, page: 2 }).expect(200);
      expect(page1.body.items).toHaveLength(1);
      expect(page2.body.items[0].id).not.toBe(page1.body.items[0].id);
      expect(page1.body.totalPages).toBe(page1.body.total);
      expect(new Date(page1.body.items[0].at).getTime()).toBeGreaterThanOrEqual(new Date(page2.body.items[0].at).getTime());

      const future = new Date(Date.now() + 60_000).toISOString();
      expect((await changes(auditor.token, { from: future }).expect(200)).body.total).toBe(0);
      const past = new Date(Date.now() - 3600_000).toISOString();
      expect((await changes(auditor.token, { personId: user.id, from: past, to: future }).expect(200)).body.total).toBeGreaterThanOrEqual(3);
      expect((await changes(auditor.token, { personId: user.id, outcome: 'denied' }).expect(200)).body.total).toBe(0);
      expect((await changes(auditor.token, { personId: user.id, type: 'roles' }).expect(200)).body.total).toBe(0);
      await changes(auditor.token, { outcome: 'maybe' }).expect(400);
      await changes(auditor.token, { personId: 'not-an-id' }).expect(400);
      await changes(auditor.token, { person: 'x' }).expect(400);
    });

    it('lists refused attempts too, in plain words', async () => {
      const target = await createUser(t, admin, { firstName: 'Tess', lastName: 'Target' });
      const manager = await userWithRole(t, admin, 'user');
      await t.http().patch(`/api/v1/users/${target.id}`).set(bearer(manager.token)).send({ department: 'x' }).expect((r) => expect([403, 404]).toContain(r.status));
      const res = await changes(auditor.token, { outcome: 'denied', type: 'users' }).expect(200);
      expect((res.body.items as Entry[]).every((e) => e.outcome === 'denied')).toBe(true);
    });

    it('keeps security events out of it: they are audit logs', async () => {
      const res = await changes(auditor.token, { limit: 100 }).expect(200);
      expect((res.body.items as Entry[]).some((e) => e.action.startsWith('auth:'))).toBe(false);
    });

    it('follows the same scope as the audit trail list', async () => {
      const onlyRoles = await userWithGrants(t, admin, {
        level: 150,
        grants: [{ permission: 'audit-trail:read', condition: { attr: 'resource.resourceType', op: 'eq', value: 'roles' } }],
      });
      const res = await changes(onlyRoles.token, { limit: 100 }).expect(200);
      expect(res.body.total).toBeGreaterThan(0);
      expect((res.body.items as Entry[]).every((e) => e.target?.type === 'roles')).toBe(true);
    });

    it('is closed to people without audit-trail:read', async () => {
      await changes(plain.token).expect(403);
      await t.http().get('/api/v1/audit-trail/changes').expect(401);
      await t.http().get('/api/v1/audit-trail/filters').set(bearer(plain.token)).expect(403);
    });

    it('does not break the raw audit trail routes', async () => {
      const raw = await t.http().get('/api/v1/audit-trail').set(bearer(auditor.token)).expect(200);
      expect(raw.body.items[0]).toHaveProperty('details');
      const one = await t.http().get(`/api/v1/audit-trail/${raw.body.items[0].id}`).set(bearer(auditor.token)).expect(200);
      expect(one.body.id).toBe(raw.body.items[0].id);
    });
  });

  describe('GET /audit-trail/filters', () => {
    it('offers the kinds of thing and the actions with plain labels, and how long entries are kept', async () => {
      const res = await t.http().get('/api/v1/audit-trail/filters').set(bearer(auditor.token)).expect(200);
      expect(res.body.types).toContainEqual({ value: 'users', label: 'Account' });
      expect(res.body.actions).toContainEqual({ value: 'users:update', label: 'Account updated', type: 'users' });
      expect(res.body.retention).toEqual({ auditTrailDays: expect.any(Number), auditLogsDays: expect.any(Number) });
    });
  });

  describe('data retention', () => {
    const retention = (headers: Record<string, string>, body: object) => t.http().put('/api/v1/settings/retention').set({ ...bearer(admin), ...headers }).send(body);

    it('is part of the settings, with the defaults', async () => {
      const res = await t.http().get('/api/v1/settings').set(bearer(admin)).expect(200);
      expect(res.body.retention).toEqual({ auditTrailDays: 365, auditLogsDays: 90 });
    });

    it('refuses less than 90 days, more than 3650, and anything that is not whole days', async () => {
      for (const days of [1, 30, 89, 3651, -1, 100.5]) await retention({}, { auditTrailDays: days }).expect(400);
      await retention({}, { auditLogsDays: 'a lot' }).expect(400);
      await retention({}, {}).expect(400);
      await retention({}, { forever: true }).expect(400);
      expect((await t.http().get('/api/v1/settings').set(bearer(admin))).body.retention.auditTrailDays).toBe(365);
    });

    it('keeps retention out of the general settings route, and needs settings:update', async () => {
      await t.http().put('/api/v1/settings').set(bearer(admin)).send({ retention: { auditTrailDays: 400 } }).expect(400);
      await retention({}, { auditTrailDays: 400 }).expect(200);
      await t.http().put('/api/v1/settings/retention').set(bearer(auditor.token)).send({ auditTrailDays: 500 }).expect(403);
      await t.http().put('/api/v1/settings/retention').send({ auditTrailDays: 500 }).expect(401);
    });

    it('changes the values, accepts keep forever, and audits each change with before and after', async () => {
      await retention({}, { auditTrailDays: 365, auditLogsDays: 90 }).expect(200);
      const res = await retention({}, { auditTrailDays: 730, auditLogsDays: 0 }).expect(200);
      expect(res.body.retention).toEqual({ auditTrailDays: 730, auditLogsDays: 0 });
      expect((await t.http().get('/api/v1/settings').set(bearer(admin))).body.retention).toEqual({ auditTrailDays: 730, auditLogsDays: 0 });
      expect((await t.http().get('/api/v1/audit-logs/retention').set(bearer(admin)).expect(200)).body).toEqual({ days: 0 });

      const trail = await changes(auditor.token, { type: 'settings', action: 'settings:update' }).expect(200);
      const entry = (trail.body.items as Entry[]).find((e) => e.target?.label === 'Data retention')!;
      expect(entry.summary).toContain(`${adminName} changed the data retention`);
      expect(entry.changes).toEqual([
        { field: 'retention.auditTrailDays', label: 'Keep the audit trail for', from: '365 days', to: '730 days', secret: false },
        { field: 'retention.auditLogsDays', label: 'Keep audit logs and request logs for', from: '90 days', to: 'Forever', secret: false },
      ]);
      await retention({}, { auditTrailDays: 365, auditLogsDays: 90 }).expect(200);
    });

    it('needs a recent verification when the person has a second step', async () => {
      await t.http().put('/api/v1/settings').set(bearer(admin)).send(POLICY(true)).expect(200);
      const owner = await userWithGrants(t, admin, { level: 150, grants: [{ permission: 'settings:update' }, { permission: 'settings:read' }] });
      const check = await emailStepUp(t, owner.token);
      const enrollment = (await t.http().post('/api/v1/auth/mfa/enroll').set(bearer(owner.token)).set(check).expect(201)).body;
      const codes = new TotpGenerator(enrollment.secret);
      await t.http().post('/api/v1/auth/mfa/confirm').set(bearer(owner.token)).set(check).send({ code: codes.next() }).expect(200);

      const blocked = await t.http().put('/api/v1/settings/retention').set(bearer(owner.token)).send({ auditTrailDays: 500 }).expect(403);
      expect(blocked.body.errorCode).toBe('step_up_required');

      const start = await t.http().post('/api/v1/auth/step-up/start').set(bearer(owner.token)).send({ context: 'sensitive' }).expect(200);
      const verified = await t
        .http()
        .post('/api/v1/auth/step-up/verify')
        .set(bearer(owner.token))
        .send({ mfaToken: start.body.mfaToken, method: 'totp', code: codes.next() })
        .expect(200);
      const res = await t.http().put('/api/v1/settings/retention').set(bearer(owner.token)).set({ 'X-Step-Up': verified.body.stepUpToken }).send({ auditTrailDays: 500 }).expect(200);
      expect(res.body.retention.auditTrailDays).toBe(500);
      await t.http().put('/api/v1/settings').set(bearer(admin)).send(POLICY(false)).expect(200);
      await retention({}, { auditTrailDays: 365, auditLogsDays: 90 }).expect(200);
    });

    it('purges what the setting no longer keeps, never anything under 90 days, and each kind by its own period', async () => {
      await retention({}, { auditTrailDays: 120, auditLogsDays: 90 }).expect(200);
      const repository = t.app.get(DataSource).getRepository(AuditTrailEntity);
      const now = Date.now();
      const tag = randomSuffix();
      const row = (action: string, ageDays: number) => ({
        id: newId(),
        actorId: null,
        action,
        resourceType: null,
        resourceId: tag,
        outcome: 'success' as const,
        ip: null,
        userAgent: null,
        requestId: null,
        details: null,
        createdAt: new Date(now - ageDays * DAY),
      });
      const rows = {
        oldChange: row('users:update', 200),
        keptChange: row('users:update', 100),
        oldEvent: row('auth:login', 100),
        keptEvent: row('auth:login', 60),
        newest: row('users:update', 1),
      };
      // One at a time: MySQL pairs the ids of a multi-row insert with the wrong rows when their values differ.
      for (const value of Object.values(rows)) await repository.insert(value);

      const result = await t.app.get(AuditRetentionService).purge(new Date(now));
      expect(result.trail).toBeGreaterThanOrEqual(1);
      expect(result.events).toBeGreaterThanOrEqual(1);
      const left = new Set((await repository.find({ where: { resourceId: tag } })).map((r) => r.id));
      expect(left.has(rows.oldChange.id)).toBe(false);
      expect(left.has(rows.oldEvent.id)).toBe(false);
      expect(left.has(rows.keptChange.id)).toBe(true);
      expect(left.has(rows.keptEvent.id)).toBe(true);
      expect(left.has(rows.newest.id)).toBe(true);
    });

    it('keeps everything when set to keep forever, and never touches entries under 90 days even with an old setting', async () => {
      await retention({}, { auditTrailDays: 0, auditLogsDays: 0 }).expect(200);
      const repository = t.app.get(DataSource).getRepository(AuditTrailEntity);
      const tag = randomSuffix();
      const ancient = { id: newId(), actorId: null, action: 'users:update', resourceType: null, resourceId: tag, outcome: 'success' as const, ip: null, userAgent: null, requestId: null, details: null, createdAt: new Date(Date.now() - 2000 * DAY) };
      await repository.insert(ancient);
      await t.app.get(AuditRetentionService).purge();
      expect(await repository.findOneBy({ id: ancient.id })).not.toBeNull();
      await repository.delete({ id: ancient.id });
      await retention({}, { auditTrailDays: 365, auditLogsDays: 90 }).expect(200);
    });
  });
});
