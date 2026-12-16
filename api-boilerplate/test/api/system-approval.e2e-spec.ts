import { DataSource } from 'typeorm';
import { ConfigValueEntity } from '../../dist/system/entities/config-value.entity.js';
import { ScheduledActivityEntity } from '../../dist/schedule/entities/scheduled-activity.entity.js';
import { ActivityNoticeEntity } from '../../dist/schedule/entities/activity-notice.entity.js';
import { RunnerService } from '../../dist/schedule/runner.service.js';
import { bearer, createTestApp, type TestApp } from '../app.js';
import { adminToken, randomSuffix, userWithRole, waitFor, type TestUser } from './helpers.js';

// ConfigModule reads the environment when the application module is imported, so this must run before the imports.
vi.hoisted(() => {
  process.env.SYSTEM_CONFIG_APPROVALS = '2';
});

const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

describe('four-eyes approval', () => {
  let t: TestApp;
  let admin: string;
  let operator: string;
  let developer: TestUser;
  let member: TestUser;
  let dataSource: DataSource;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    operator = (await userWithRole(t, admin, 'developer')).token;
    developer = await userWithRole(t, admin, 'developer');
    member = await userWithRole(t, admin, 'user');
    dataSource = t.app.get(DataSource);
  });
  afterAll(async () => {
    await dataSource.getRepository(ConfigValueEntity).delete({ service: 'api' });
    await t.close();
  });

  const propose = (token: string, key: string, value: string | null) =>
    t.http().put('/api/v1/system/config').set(bearer(token)).send({ reason: 'Needs a second pair of eyes', changes: [{ key, value }] });
  const act = (token: string, id: string, action: 'approve' | 'reject', body: object = {}) => t.http().post(`/api/v1/system/config/versions/${id}/${action}`).set(bearer(token)).send(body);
  const item = async (key: string) => ((await t.http().get('/api/v1/system/config').set(bearer(operator)).expect(200)).body.items as { key: string; source: string; value: string | null }[]).find((i) => i.key === key)!;
  const inbox = async (token: string) => (await t.http().get('/api/v1/notifications').query({ limit: 50 }).set(bearer(token)).expect(200)).body.items as { type: string; title: string }[];

  describe('configuration', () => {
    it('keeps a change pending until another person approves it', async () => {
      expect((await t.http().get('/api/v1/system/status').set(bearer(operator)).expect(200)).body.approvals).toBe(2);
      const pending = (await propose(operator, 'MFA_ISSUER', `First ${randomSuffix()}`).expect(200)).body;
      expect(pending).toMatchObject({ status: 'pending', appliedAt: null, approvedBy: null });
      expect((await item('MFA_ISSUER')).source).not.toBe('override');
      const status = (await t.http().get('/api/v1/system/status').set(bearer(operator)).expect(200)).body;
      expect(status.pending).toEqual([{ id: pending.id, service: 'api', version: pending.version }]);

      const self = await act(operator, pending.id, 'approve').expect(403);
      expect(self.body.errorCode).toBe('self_approval');
      expect((await item('MFA_ISSUER')).source).not.toBe('override');

      const approved = (await act(developer.token, pending.id, 'approve').expect(200)).body;
      expect(approved).toMatchObject({ status: 'applied', approvedBy: { id: developer.id }, createdBy: { name: expect.any(String) } });
      expect(await item('MFA_ISSUER')).toMatchObject({ source: 'override', value: pending.changes[0].to });
      expect((await act(developer.token, pending.id, 'approve').expect(409)).body.errorCode).toBe('config_not_pending');
      const audit = await t.http().get('/api/v1/audit-trail').query({ action: 'system:config-approve', resourceId: pending.id }).set(bearer(operator)).expect(200);
      expect(audit.body.items).toHaveLength(1);
    });

    it('tells the developers about a proposal and its approval', async () => {
      const pending = (await propose(operator, 'MFA_ISSUER', `Second ${randomSuffix()}`).expect(200)).body;
      const proposed = await waitFor(async () => (await inbox(developer.token)).find((n) => n.type === 'system.config-propose'));
      expect(proposed.title).toBe('A configuration change needs approval');
      await act(developer.token, pending.id, 'approve').expect(200);
      await waitFor(async () => (await inbox(operator)).find((n) => n.type === 'system.config-approve'));
    });

    it('lets a newer proposal replace the older one, and a rejection end it', async () => {
      const first = (await propose(operator, 'LOGIN_LOCKOUT_MINUTES', '31').expect(200)).body;
      const second = (await propose(developer.token, 'LOGIN_LOCKOUT_MINUTES', '32').expect(200)).body;
      expect((await t.http().get(`/api/v1/system/config/versions/${first.id}`).set(bearer(operator)).expect(200)).body.status).toBe('superseded');
      expect((await act(developer.token, first.id, 'approve').expect(409)).body.errorCode).toBe('config_not_pending');
      const rejected = (await act(operator, second.id, 'reject', { reason: 'Not the right value' }).expect(200)).body;
      expect(rejected.status).toBe('rejected');
      expect((await act(operator, second.id, 'approve').expect(409)).body.errorCode).toBe('config_not_pending');
      expect(await item('LOGIN_LOCKOUT_MINUTES')).toMatchObject({ source: 'env' });
    });

    it('still validates a proposal before it is saved', async () => {
      const res = await propose(operator, 'LOGIN_LOCKOUT_MINUTES', 'never').expect(400);
      expect(res.body.errorCode).toBe('config_invalid');
    });

    it('puts a restore through the same approval', async () => {
      const first = (await propose(operator, 'MFA_ISSUER', `Restore me ${randomSuffix()}`).expect(200)).body;
      await act(developer.token, first.id, 'approve').expect(200);
      const second = (await propose(operator, 'MFA_ISSUER', `Not me ${randomSuffix()}`).expect(200)).body;
      await act(developer.token, second.id, 'approve').expect(200);
      const restore = (await t.http().post(`/api/v1/system/config/versions/${first.id}/restore`).set(bearer(operator)).send({ reason: 'Back to the first one' }).expect(201)).body;
      expect(restore).toMatchObject({ status: 'pending', restoredFromVersion: first.version });
      expect(await item('MFA_ISSUER')).toMatchObject({ value: second.changes[0].to });
      expect((await act(operator, restore.id, 'approve').expect(403)).body.errorCode).toBe('self_approval');
      await act(developer.token, restore.id, 'approve').expect(200);
      expect(await item('MFA_ISSUER')).toMatchObject({ value: first.changes[0].to });
    });

    it('keeps the approval endpoints away from people without the permission', async () => {
      const pending = (await propose(operator, 'MFA_ISSUER', `Guarded ${randomSuffix()}`).expect(200)).body;
      await act(member.token, pending.id, 'approve').expect(403);
      await act(member.token, pending.id, 'reject', { reason: 'Not allowed to do this' }).expect(403);
      await act(operator, pending.id, 'reject', { reason: 'Cleaning up after the check' }).expect(200);
    });
  });

  describe('scheduled restarts and configuration changes', () => {
    const post = (token: string, payload: object) => t.http().post('/api/v1/system/activities').set(bearer(token)).send(payload);
    const approve = (token: string, id: string) => t.http().post(`/api/v1/system/activities/${id}/approve`).set(bearer(token));
    const notices = (id: string) => dataSource.getRepository(ActivityNoticeEntity).find({ where: { activityId: id } });
    const base = (patch: object = {}) => ({ type: 'restart', title: `Weekly restart ${randomSuffix()}`, startsAt: iso(48 * HOUR), payload: { service: 'api', mode: 'rolling' }, ...patch });

    it('wait for a second person, who tells everyone by approving', async () => {
      const activity = (await post(operator, base()).expect(201)).body;
      expect(activity).toMatchObject({ requiresApproval: true, approvedBy: null, status: 'scheduled' });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await notices(activity.id)).toHaveLength(0);
      expect((await t.http().get('/api/v1/status').expect(200)).body.upcoming.map((u: { id: string }) => u.id)).not.toContain(activity.id);
      expect((await approve(operator, activity.id).expect(403)).body.errorCode).toBe('self_approval');
      await approve(member.token, activity.id).expect(403);

      const approved = (await approve(developer.token, activity.id).expect(200)).body;
      expect(approved.approvedBy.id).toBe(developer.id);
      await waitFor(async () => ((await notices(activity.id)).some((n) => n.noticeKey === 'scheduled' && n.state === 'delivered') ? true : undefined));
      expect((await approve(developer.token, activity.id).expect(409)).body.errorCode).toBe('not_pending');
      await t.http().post(`/api/v1/system/activities/${activity.id}/cancel`).set(bearer(operator)).send({ reason: 'Cleaning up after the check' }).expect(200);
    });

    it('do not run without approval, and are marked failed instead of surprising anyone', async () => {
      const activity = (await post(operator, base()).expect(201)).body;
      await dataSource.getRepository(ScheduledActivityEntity).update({ id: activity.id }, { startsAt: new Date(Date.now() - 45 * MIN) });
      await t.app.get(RunnerService).tick();
      const failed = (await t.http().get(`/api/v1/system/activities/${activity.id}`).set(bearer(operator)).expect(200)).body;
      expect(failed.status).toBe('failed');
      expect(failed.result.reason).toContain('could not start on time');
      expect(await notices(activity.id)).toEqual([expect.objectContaining({ noticeKey: 'failed' })]);
      await approve(developer.token, activity.id).expect(409);
    });

    it('apply an earlier configuration version at the start time', async () => {
      const first = (await propose(operator, 'MFA_ISSUER', `Scheduled back ${randomSuffix()}`).expect(200)).body;
      await act(developer.token, first.id, 'approve').expect(200);
      const second = (await propose(operator, 'MFA_ISSUER', `Scheduled away ${randomSuffix()}`).expect(200)).body;
      await act(developer.token, second.id, 'approve').expect(200);

      const missing = await post(operator, base({ type: 'config_change', payload: { service: 'api', version: 9999, restart: 'none' } })).expect(400);
      expect(missing.body.errorCode).toBe('unknown_config_version');
      const activity = (await post(operator, base({ type: 'config_change', payload: { service: 'api', version: first.version, restart: 'none' } })).expect(201)).body;
      expect(activity.requiresApproval).toBe(true);
      await approve(developer.token, activity.id).expect(200);
      expect(await item('MFA_ISSUER')).toMatchObject({ value: second.changes[0].to });

      await dataSource.getRepository(ScheduledActivityEntity).update({ id: activity.id }, { startsAt: new Date(Date.now() - MIN) });
      const runner = t.app.get(RunnerService);
      await runner.tick();
      expect(await item('MFA_ISSUER')).toMatchObject({ value: first.changes[0].to });
      await runner.tick();
      const done = (await t.http().get(`/api/v1/system/activities/${activity.id}`).set(bearer(operator)).expect(200)).body;
      expect(done).toMatchObject({ status: 'completed', result: { outcome: 'applied' } });
      const versions = (await t.http().get('/api/v1/system/config/versions').query({ limit: 1 }).set(bearer(operator)).expect(200)).body.items[0];
      expect(versions).toMatchObject({ status: 'applied', restoredFromVersion: first.version, approvedBy: null });
      const audit = await t.http().get('/api/v1/audit-trail').query({ action: 'system:config-restore' }).set(bearer(operator)).expect(200);
      expect(audit.body.items[0].details.scheduledActivityId).toBe(activity.id);
    });

    it('leave announcement-only activities without an approval step', async () => {
      const update = (await post(operator, base({ type: 'update', payload: {} })).expect(201)).body;
      expect(update.requiresApproval).toBe(false);
      await t.http().post(`/api/v1/system/activities/${update.id}/cancel`).set(bearer(operator)).send({ reason: 'Cleaning up after the check' }).expect(200);
    });
  });
});
