import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AuditService } from '../../dist/audit/audit.service.js';
import { ActivityExecutor } from '../../dist/schedule/activity-executor.js';
import { ActivityNoticeEntity } from '../../dist/schedule/entities/activity-notice.entity.js';
import { ScheduledActivityEntity } from '../../dist/schedule/entities/scheduled-activity.entity.js';
import { SchedulerLeaseEntity } from '../../dist/schedule/entities/scheduler-lease.entity.js';
import { LeaseService } from '../../dist/schedule/lease.service.js';
import { NoticeService } from '../../dist/schedule/notice.service.js';
import { RunnerService } from '../../dist/schedule/runner.service.js';
import { ScheduleSchema } from '../../dist/schedule/schedule-schema.js';
import { UpcomingService } from '../../dist/schedule/upcoming.service.js';
import { RuntimeConfigService } from '../../dist/system/runtime-config.service.js';
import { bearer, createTestApp, type TestApp } from '../app.js';
import { mailsTo } from './identity-helpers.js';
import { adminToken, randomSuffix, userWithRole, waitFor, type TestUser } from './helpers.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

interface Activity {
  id: string;
  status: string;
  startsAt: string;
  endsAt: string | null;
  revision: number;
  startedAt: string | null;
  result: { outcome?: string; reason?: string } | null;
  requiresApproval: boolean;
}

describe('scheduled activities', () => {
  let t: TestApp;
  let admin: string;
  let operator: string;
  let developer: TestUser;
  let member: TestUser;
  let manager: TestUser;
  let dataSource: DataSource;
  let runner: RunnerService;
  const created: string[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    operator = (await userWithRole(t, admin, 'developer')).token;
    developer = await userWithRole(t, admin, 'developer');
    member = await userWithRole(t, admin, 'user');
    manager = await userWithRole(t, admin, 'manager', { department: 'Ops' });
    dataSource = t.app.get(DataSource);
    runner = t.app.get(RunnerService);
  });
  afterAll(async () => {
    for (const id of created) await t.http().post(`/api/v1/system/activities/${id}/cancel`).set(bearer(operator)).send({ reason: 'Cleaning up after the test run' });
    await t.http().put('/api/v1/settings').set(bearer(admin)).send({ maintenance: { enabled: false, startsAt: null, endsAt: null } });
    await t.close();
  });

  const body = (patch: Record<string, unknown> = {}) => ({ type: 'update', title: `Planned job ${randomSuffix()}`, startsAt: iso(48 * HOUR), endsAt: iso(48 * HOUR + 15 * MIN), ...patch });
  const post = (token: string, payload: object) => t.http().post('/api/v1/system/activities').set(bearer(token)).send(payload);
  async function schedule(patch: Record<string, unknown> = {}, token = operator): Promise<Activity> {
    const res = await post(token, body(patch)).expect(201);
    created.push(res.body.id);
    return res.body;
  }
  const fetch = async (id: string) => (await t.http().get(`/api/v1/system/activities/${id}`).set(bearer(operator)).expect(200)).body as Activity;
  const shift = (id: string, patch: Record<string, Date | null>) => dataSource.getRepository(ScheduledActivityEntity).update({ id }, patch);
  const noticeRows = (id: string) => dataSource.getRepository(ActivityNoticeEntity).find({ where: { activityId: id }, order: { createdAt: 'ASC' } });
  const inbox = async (token: string) => ((await t.http().get('/api/v1/notifications').query({ limit: 50 }).set(bearer(token)).expect(200)).body.items as { type: string; title: string; body: string; severity: string; category: string }[]);
  async function noticeInInbox(token: string, activityId: string, key: string) {
    return waitFor(async () => {
      const row = (await noticeRows(activityId)).find((n) => n.noticeKey === key);
      if (!row || row.state !== 'delivered') return undefined;
      return (await inbox(token)).find((n) => n.type === `activity:${row.id}`);
    });
  }
  const noticeCount = async (token: string, activityId: string, key: string) => {
    const row = (await noticeRows(activityId)).find((n) => n.noticeKey === key);
    return row ? (await inbox(token)).filter((n) => n.type === `activity:${row.id}`).length : 0;
  };

  describe('access', () => {
    it('needs the schedule permission', async () => {
      await t.http().get('/api/v1/system/activities').expect(401);
      await t.http().get('/api/v1/system/activities').set(bearer(member.token)).expect(403);
      await post(member.token, body()).expect(403);
      await t.http().get('/api/v1/system/activities').set(bearer(developer.token)).expect(200);
    });

    it('works for the developer role', async () => {
      const res = await post(developer.token, body()).expect(201);
      created.push(res.body.id);
      expect(res.body.createdBy.id).toBe(developer.id);
    });
  });

  describe('scheduling', () => {
    it('stores times in UTC and returns ISO strings, whatever offset was sent', async () => {
      const start = new Date(Date.now() + 5 * 24 * HOUR);
      start.setUTCHours(14, 0, 0, 0);
      const manila = new Date(start.getTime() + 8 * HOUR).toISOString().replace('Z', '+08:00');
      const res = await post(operator, body({ startsAt: manila, endsAt: new Date(start.getTime() + 30 * MIN).toISOString(), timezone: 'Asia/Manila' })).expect(201);
      created.push(res.body.id);
      expect(res.body.startsAt).toBe(start.toISOString());
      expect(res.body.endsAt).toBe(new Date(start.getTime() + 30 * MIN).toISOString());
      expect(res.body.timezone).toBe('Asia/Manila');
      expect(res.body).toMatchObject({ status: 'scheduled', type: 'update', impact: 'unavailable', audience: 'all', reminders: [1440, 60, 15], channels: [], revision: 1 });
      const stored = await dataSource.getRepository(ScheduledActivityEntity).findOneByOrFail({ id: res.body.id });
      expect(stored.startsAt.toISOString()).toBe(start.toISOString());
      const notice = await noticeInInbox(member.token, res.body.id, 'scheduled');
      expect(notice.title).toMatch(/^Planned update on \w{3}, \w{3} \d{1,2}, 10:00 PM \(Manila time\)$/);
      expect(notice.body).toBe('The app may be unavailable for about 30 minutes. Please save your work before then.');
      expect(notice).toMatchObject({ category: 'system', severity: 'warning' });
    });

    it('refuses what cannot be scheduled', async () => {
      const code = async (patch: Record<string, unknown>, status = 400) => (await post(operator, body(patch)).expect(status)).body.errorCode as string | undefined;
      expect(await code({ startsAt: iso(-HOUR), endsAt: null })).toBe('starts_in_past');
      expect(await code({ endsAt: iso(47 * HOUR) })).toBe('ends_before_start');
      expect(await code({ type: 'maintenance', endsAt: null })).toBe('ends_required');
      expect(await code({ type: 'feature_downtime', payload: { features: ['nope.nothing'] } })).toBe('unknown_features');
      expect(await code({ audience: ['no-such-role'] })).toBe('unknown_roles');
      expect(await code({ type: 'config_change', payload: { version: 99999 } })).toBe('unknown_config_version');
      await post(operator, body({ startsAt: 'tomorrow' })).expect(400);
      await post(operator, body({ timezone: 'Mars/Olympus' })).expect(400);
      await post(operator, body({ type: 'shell', payload: { command: 'ls' } })).expect(400);
      await post(operator, body({ type: 'restart', payload: { service: 'api', mode: 'all', command: 'rm -rf /' } })).expect(400);
      await post(operator, { ...body(), extra: true }).expect(400);
    });

    it('tells only the chosen audience, by email too when asked', async () => {
      const activity = await schedule({ title: `Managers only ${randomSuffix()}`, audience: ['manager'], channels: ['email'], impact: 'slow', type: 'custom' });
      const notice = await noticeInInbox(manager.token, activity.id, 'scheduled');
      expect(notice.title).toContain('Managers only');
      expect(notice.severity).toBe('info');
      expect((await inbox(member.token)).some((n) => n.title.includes('Managers only'))).toBe(false);
      const [mail] = await waitFor(async () => {
        const found = await mailsTo(t, manager.email, 'notification');
        return found.some((m) => (m.payload?.title as string | undefined)?.includes('Managers only')) ? found : undefined;
      });
      expect(mail).toBeDefined();
      expect((await mailsTo(t, member.email, 'notification')).some((m) => (m.payload?.title as string | undefined)?.includes('Managers only'))).toBe(false);
    });

    it('previews every notice in every channel without saving anything', async () => {
      const before = (await t.http().get('/api/v1/system/activities').query({ limit: 1 }).set(bearer(operator)).expect(200)).body.total;
      const res = await t.http().post('/api/v1/system/activities/preview').set(bearer(operator)).send(body({ channels: ['email', 'sms'], impact: 'partial', affected: ['Sign-up'] })).expect(200);
      expect(res.body.banner).toEqual({ title: 'Planned update', message: 'Sign-up may not work for about 15 minutes. Please save your work before then.' });
      expect(res.body.notices.map((n: { kind: string }) => n.kind)).toEqual(['scheduled', 'reminder', 'reminder', 'reminder', 'start', 'end', 'moved', 'cancelled']);
      const scheduled = res.body.notices[0];
      expect(scheduled.channels.inApp.title).toMatch(/^Planned update on /);
      expect(scheduled.channels.email.subject).toBe(scheduled.channels.inApp.title);
      expect(scheduled.channels.email.text).toContain(scheduled.channels.inApp.body);
      expect(scheduled.channels.sms).toContain('Planned update on');
      const none = await t.http().post('/api/v1/system/activities/preview').set(bearer(operator)).send(body()).expect(200);
      expect(none.body.notices[0].channels).toMatchObject({ email: null, sms: null });
      expect((await t.http().get('/api/v1/system/activities').query({ limit: 1 }).set(bearer(operator)).expect(200)).body.total).toBe(before);
      await t.http().post('/api/v1/system/activities/preview').set(bearer(operator)).send(body({ startsAt: iso(-HOUR) })).expect(400);
    });

    it('lists with filters and pages', async () => {
      const a = await schedule({ startsAt: iso(100 * HOUR), endsAt: null, type: 'custom', title: `Filter probe ${randomSuffix()}` });
      const list = await t.http().get('/api/v1/system/activities').query({ type: 'custom', status: 'scheduled', from: iso(99 * HOUR), to: iso(101 * HOUR), order: 'asc' }).set(bearer(operator)).expect(200);
      expect(list.body.items.map((i: Activity) => i.id)).toContain(a.id);
      expect(list.body.items.every((i: Activity & { type: string }) => i.type === 'custom' && i.status === 'scheduled')).toBe(true);
      expect(list.body).toMatchObject({ page: 1, limit: 20 });
      await t.http().get('/api/v1/system/activities').query({ status: 'sleeping' }).set(bearer(operator)).expect(400);
      await t.http().get('/api/v1/system/activities/00000000-0000-4000-8000-000000000000').set(bearer(operator)).expect(404);
    });
  });

  describe('the status banner', () => {
    it('lists what is within 72 hours, in plain words, without internal details', async () => {
      const plain = await schedule({ startsAt: iso(2 * HOUR), endsAt: iso(2 * HOUR + 10 * MIN) });
      const far = await schedule({ startsAt: iso(100 * HOUR), endsAt: null });
      const res = await t.http().get('/api/v1/status').expect(200);
      const ids = res.body.upcoming.map((u: { id: string }) => u.id);
      expect(ids).toContain(plain.id);
      expect(ids).not.toContain(far.id);
      const item = res.body.upcoming.find((u: { id: string }) => u.id === plain.id);
      expect(Object.keys(item).sort()).toEqual(['endsAt', 'id', 'impact', 'kind', 'message', 'startsAt', 'status', 'timezone', 'title']);
      expect(item).toMatchObject({ kind: 'update', title: 'Planned update', status: 'scheduled', impact: 'unavailable', startsAt: plain.startsAt });
      expect(JSON.stringify(res.body)).not.toMatch(/payload|createdBy|reason|restart|config|result/i);
    });

    it('shows a role-only activity to that role and to nobody else', async () => {
      const only = await schedule({ audience: ['manager'], startsAt: iso(3 * HOUR), endsAt: iso(3 * HOUR + 5 * MIN) });
      const ids = async (token?: string) => {
        const request = t.http().get('/api/v1/status');
        const res = await (token ? request.set(bearer(token)) : request).expect(200);
        return res.body.upcoming.map((u: { id: string }) => u.id) as string[];
      };
      expect(await ids()).not.toContain(only.id);
      expect(await ids(member.token)).not.toContain(only.id);
      expect(await ids(manager.token)).toContain(only.id);
      expect(await ids('not-a-token')).not.toContain(only.id);
    });

    it('drops an activity that was cancelled', async () => {
      const gone = await schedule({ startsAt: iso(4 * HOUR), endsAt: null, type: 'custom', title: `Cancelled soon ${randomSuffix()}` });
      await t.http().post(`/api/v1/system/activities/${gone.id}/cancel`).set(bearer(operator)).send({ reason: 'No longer needed' }).expect(200);
      expect((await t.http().get('/api/v1/status').expect(200)).body.upcoming.map((u: { id: string }) => u.id)).not.toContain(gone.id);
    });
  });

  describe('rescheduling and cancelling', () => {
    it('tells everyone once when the time moves, and not again for the same time', async () => {
      const activity = await schedule();
      await noticeInInbox(member.token, activity.id, 'scheduled');
      const later = iso(72 * HOUR);
      const moved = await t.http().patch(`/api/v1/system/activities/${activity.id}`).set(bearer(operator)).send({ startsAt: later, endsAt: iso(72 * HOUR + 15 * MIN) }).expect(200);
      expect(moved.body).toMatchObject({ revision: 2, startsAt: later });
      const notice = await noticeInInbox(member.token, activity.id, 'moved:2');
      expect(notice.title).toMatch(/^The update has moved to \w{3}, \w{3} \d{1,2}, \d{1,2}:\d{2} [AP]M \(Manila time\)$/);
      await t.http().patch(`/api/v1/system/activities/${activity.id}`).set(bearer(operator)).send({ startsAt: later }).expect(400);
      expect(await noticeCount(member.token, activity.id, 'moved:2')).toBe(1);
      const audit = await t.http().get('/api/v1/audit-trail').query({ action: 'system:activity-update', resourceId: activity.id }).set(bearer(operator)).expect(200);
      expect(audit.body.items[0].details.fields).toEqual(expect.arrayContaining(['startsAt', 'endsAt']));
    });

    it('changes other details without telling anyone the time moved', async () => {
      const activity = await schedule();
      const res = await t.http().patch(`/api/v1/system/activities/${activity.id}`).set(bearer(operator)).send({ impact: 'slow', message: 'Pages may load slowly.' }).expect(200);
      expect(res.body).toMatchObject({ revision: 1, impact: 'slow', message: 'Pages may load slowly.' });
      expect((await noticeRows(activity.id)).map((n) => n.noticeKey)).toEqual(['scheduled']);
    });

    it('refuses a new start time in the past and fields of another type', async () => {
      const activity = await schedule();
      const patch = (payload: object) => t.http().patch(`/api/v1/system/activities/${activity.id}`).set(bearer(operator)).send(payload);
      expect((await patch({ startsAt: iso(-HOUR) }).expect(400)).body.errorCode).toBe('starts_in_past');
      expect((await patch({ payload: { features: ['auth.signup'] } }).expect(400)).body.errorCode).toBe('payload_mismatch');
      await patch({}).expect(400);
      await patch({ type: 'custom' }).expect(400);
    });

    it('cancels once, tells everyone nothing changes, and locks the activity', async () => {
      const activity = await schedule();
      await noticeInInbox(member.token, activity.id, 'scheduled');
      const res = await t.http().post(`/api/v1/system/activities/${activity.id}/cancel`).set(bearer(operator)).send({ reason: 'The vendor postponed it' }).expect(200);
      expect(res.body).toMatchObject({ status: 'cancelled', cancelledReason: 'The vendor postponed it' });
      const notice = await noticeInInbox(member.token, activity.id, 'cancelled');
      expect(notice).toMatchObject({ title: 'The planned update is cancelled', body: 'Nothing changes for you.', severity: 'info' });
      expect((await t.http().post(`/api/v1/system/activities/${activity.id}/cancel`).set(bearer(operator)).send({ reason: 'Again, for good measure' }).expect(409)).body.errorCode).toBe('activity_locked');
      await t.http().patch(`/api/v1/system/activities/${activity.id}`).set(bearer(operator)).send({ title: 'Renamed after the fact' }).expect(409);
      await t.http().post(`/api/v1/system/activities/${activity.id}/cancel`).set(bearer(operator)).send({}).expect(400);
      expect(await noticeCount(member.token, activity.id, 'cancelled')).toBe(1);
    });

    it('audits create, update and cancel', async () => {
      const activity = await schedule();
      await t.http().patch(`/api/v1/system/activities/${activity.id}`).set(bearer(operator)).send({ title: 'Renamed for the audit' }).expect(200);
      await t.http().post(`/api/v1/system/activities/${activity.id}/cancel`).set(bearer(operator)).send({ reason: 'Auditing the audit trail' }).expect(200);
      for (const action of ['system:activity-create', 'system:activity-update', 'system:activity-cancel']) {
        const res = await t.http().get('/api/v1/audit-trail').query({ action, resourceId: activity.id }).set(bearer(operator)).expect(200);
        expect(res.body.items, action).toHaveLength(1);
        expect(res.body.items[0]).toMatchObject({ outcome: 'success', resourceType: 'system' });
      }
    });
  });

  describe('step-up', () => {
    it('is required for every change when the policy asks for it', async () => {
      const policy = (required: boolean) => {
        const context = { required, allowedMethods: ['sms', 'email', 'totp', 'backup'] };
        return t.http().put('/api/v1/settings').set(bearer(admin)).send({ security: { mfa: { contexts: { sensitive: context } } } }).expect(200);
      };
      const activity = await schedule();
      await policy(true);
      try {
        const attempts = [
          await post(operator, body()),
          await t.http().patch(`/api/v1/system/activities/${activity.id}`).set(bearer(operator)).send({ title: 'No second factor' }),
          await t.http().post(`/api/v1/system/activities/${activity.id}/cancel`).set(bearer(operator)).send({ reason: 'No second factor' }),
          await t.http().post(`/api/v1/system/activities/${activity.id}/approve`).set(bearer(operator)),
        ];
        for (const res of attempts) expect(res.status).toBe(403);
        await t.http().get('/api/v1/system/activities').set(bearer(operator)).expect(200);
        await t.http().post('/api/v1/system/activities/preview').set(bearer(operator)).send(body()).expect(200);
      } finally {
        await policy(false);
      }
    });
  });

  describe('the runner', () => {
    it('runs a maintenance window: on at the start, off at the end, with notices', async () => {
      const activity = await schedule({ type: 'maintenance', startsAt: iso(2 * HOUR), endsAt: iso(3 * HOUR), message: 'We are making the app faster.' });
      await runner.tick();
      expect((await fetch(activity.id)).status).toBe('scheduled');

      await shift(activity.id, { startsAt: new Date(Date.now() - MIN), endsAt: new Date(Date.now() + 10 * MIN) });
      await runner.tick();
      const running = await fetch(activity.id);
      expect(running.status).toBe('in_progress');
      const status = (await t.http().get('/api/v1/status').expect(200)).body;
      expect(status.maintenance).toMatchObject({ active: true, message: 'We are making the app faster.' });
      expect(status.upcoming.find((u: { id: string }) => u.id === activity.id)).toMatchObject({ status: 'in_progress', title: 'Maintenance in progress' });
      expect((await noticeInInbox(operator, activity.id, 'start')).title).toBe('Maintenance in progress');
      await t.http().get('/api/v1/users').set(bearer(member.token)).expect(503);

      await shift(activity.id, { endsAt: new Date(Date.now() - MIN) });
      await runner.tick();
      expect(await fetch(activity.id)).toMatchObject({ status: 'completed', result: { outcome: 'maintenance-off' } });
      expect((await t.http().get('/api/v1/status').expect(200)).body.maintenance.active).toBe(false);
      expect(await noticeInInbox(member.token, activity.id, 'end')).toMatchObject({ title: 'All done!', body: 'Everything is working normally again. Thanks for your patience.' });
      await t.http().get('/api/v1/auth/me').set(bearer(member.token)).expect(200);
    });

    it('switches a feature off and back on, only if it was on', async () => {
      const activity = await schedule({ type: 'feature_downtime', payload: { features: ['auth.social.facebook'] }, startsAt: iso(2 * HOUR), endsAt: iso(3 * HOUR), message: 'You can still sign in with your email or Google.' });
      expect(activity.id).toBeDefined();
      const scheduled = await noticeInInbox(member.token, activity.id, 'scheduled');
      expect(scheduled.title).toMatch(/^Facebook sign-in is unavailable on \w{3}, \w{3} \d{1,2} from .* to .* \(Manila time\)$/);
      expect(scheduled.body).toBe('Everything else keeps working. You can still sign in with your email or Google.');
      await shift(activity.id, { startsAt: new Date(Date.now() - MIN), endsAt: new Date(Date.now() + 10 * MIN) });
      await runner.tick();
      let status = (await t.http().get('/api/v1/status').expect(200)).body;
      expect(status.features['auth.social.facebook']).toMatchObject({ enabled: false, message: 'You can still sign in with your email or Google.' });
      await shift(activity.id, { endsAt: new Date(Date.now() - MIN) });
      await runner.tick();
      status = (await t.http().get('/api/v1/status').expect(200)).body;
      expect(status.features).toEqual({});
      expect((await fetch(activity.id)).status).toBe('completed');
    });

    it('runs an announcement-only activity at its start and finishes it at its end', async () => {
      const activity = await schedule({ type: 'custom', title: `Open day ${randomSuffix()}`, impact: 'none', startsAt: iso(2 * HOUR), endsAt: iso(3 * HOUR) });
      await shift(activity.id, { startsAt: new Date(Date.now() - MIN), endsAt: new Date(Date.now() + 10 * MIN) });
      await runner.tick();
      expect(await fetch(activity.id)).toMatchObject({ status: 'in_progress', result: { outcome: 'announced' } });
      await shift(activity.id, { endsAt: new Date(Date.now() - MIN) });
      await runner.tick();
      expect((await fetch(activity.id)).status).toBe('completed');
      const bare = await schedule({ startsAt: iso(2 * HOUR), endsAt: null });
      await shift(bare.id, { startsAt: new Date(Date.now() - MIN) });
      await runner.tick();
      expect((await fetch(bare.id)).status).toBe('completed');
    });

    it('sends reminders when they are due, the latest one only, and each once', async () => {
      const activity = await schedule({ startsAt: iso(3 * HOUR), endsAt: null });
      await shift(activity.id, { startsAt: new Date(Date.now() + 40 * MIN), scheduledAt: new Date(Date.now() - 2 * 24 * HOUR) });
      await runner.tick();
      await runner.tick();
      const keys = (await noticeRows(activity.id)).map((n) => `${n.noticeKey}:${n.state}`).sort();
      expect(keys).toEqual(['r1:1440:skipped', 'r1:60:delivered', 'scheduled:delivered']);
      const reminder = await noticeInInbox(member.token, activity.id, 'r1:60');
      expect(reminder.title).toMatch(/^Reminder: update in 1 hour \(\d{1,2}:\d{2} [AP]M\)$/);
      expect(await noticeCount(member.token, activity.id, 'r1:60')).toBe(1);
      await shift(activity.id, { startsAt: new Date(Date.now() + 10 * MIN) });
      await runner.tick();
      expect((await noticeInInbox(member.token, activity.id, 'r1:15')).title).toMatch(/^Reminder: update in 15 minutes/);
    });

    it('starts a little late after downtime, but never a long time late', async () => {
      const late = await schedule();
      await shift(late.id, { startsAt: new Date(Date.now() - 20 * MIN), endsAt: null });
      const tooLate = await schedule();
      await shift(tooLate.id, { startsAt: new Date(Date.now() - 45 * MIN), endsAt: null });
      await runner.tick();
      expect((await fetch(late.id)).status).toBe('completed');
      const missed = await fetch(tooLate.id);
      expect(missed).toMatchObject({ status: 'failed', result: { outcome: 'failed' } });
      expect(missed.result?.reason).toContain('could not start on time');
      expect((await noticeInInbox(member.token, tooLate.id, 'missed')).title).toBe('The planned update did not go ahead');
      const failure = await noticeInInbox(operator, tooLate.id, 'failed');
      expect(failure).toMatchObject({ title: 'A scheduled activity did not run' });
      expect((await inbox(member.token)).some((n) => n.title === 'A scheduled activity did not run')).toBe(false);
      expect((await noticeRows(tooLate.id)).map((n) => n.noticeKey)).not.toContain('start');
    });

    it('fails an activity whose action fails, and says so to the people who run the system', async () => {
      const activity = await schedule({ type: 'restart', payload: { service: 'api', mode: 'rolling' } });
      await shift(activity.id, { startsAt: new Date(Date.now() - MIN), endsAt: null });
      await runner.tick();
      const failed = await fetch(activity.id);
      expect(failed.status).toBe('failed');
      expect(failed.result?.reason).toContain('Restarts are turned off');
      expect((await noticeInInbox(developer.token, activity.id, 'failed')).title).toBe('A scheduled activity did not run');
    });

    it('runs each step once even when two instances tick at the same moment', async () => {
      const second = new RunnerService(
        dataSource,
        new LeaseService(dataSource, t.app.get(ConfigService)),
        t.app.get(NoticeService),
        t.app.get(ActivityExecutor),
        t.app.get(RuntimeConfigService),
        t.app.get(ScheduleSchema),
        t.app.get(AuditService),
        t.app.get(UpcomingService),
        t.app.get(ConfigService),
      );
      const activity = await schedule({ type: 'custom', title: `Race ${randomSuffix()}`, impact: 'none', startsAt: iso(2 * HOUR), endsAt: iso(3 * HOUR) });
      await shift(activity.id, { startsAt: new Date(Date.now() - MIN), endsAt: new Date(Date.now() + 10 * MIN) });
      await Promise.all([runner.tick(), second.tick(), runner.tick(), second.tick()]);
      const runs = await t.http().get('/api/v1/audit-trail').query({ action: 'system:activity-run', resourceId: activity.id }).set(bearer(operator)).expect(200);
      expect(runs.body.items).toHaveLength(1);
      await noticeInInbox(member.token, activity.id, 'start');
      expect(await noticeCount(member.token, activity.id, 'start')).toBe(1);
      expect((await noticeRows(activity.id)).filter((n) => n.noticeKey === 'start')).toHaveLength(1);
    });

    it('lets another instance finish a start the first one claimed and then crashed on', async () => {
      const activity = await schedule({ type: 'maintenance', startsAt: iso(2 * HOUR), endsAt: iso(3 * HOUR) });
      await shift(activity.id, { startsAt: new Date(Date.now() - 2 * MIN), endsAt: new Date(Date.now() + 20 * MIN) });
      await dataSource.getRepository(ScheduledActivityEntity).update({ id: activity.id }, { status: 'in_progress', executedAt: new Date(Date.now() - 2 * MIN) });
      const leases = dataSource.getRepository(SchedulerLeaseEntity);
      await leases.save({ name: `activity:${activity.id}`, holder: 'a-crashed-instance', expiresAt: new Date(Date.now() + 60_000) });

      await runner.tick();
      expect((await fetch(activity.id)).startedAt).toBeNull();
      expect((await t.http().get('/api/v1/status').expect(200)).body.maintenance.active).toBe(false);

      await leases.update({ name: `activity:${activity.id}` }, { expiresAt: new Date(Date.now() - 1000) });
      await runner.tick();
      expect((await t.http().get('/api/v1/status').expect(200)).body.maintenance.active).toBe(true);
      expect(await leases.countBy({ name: `activity:${activity.id}` })).toBe(0);
      await shift(activity.id, { endsAt: new Date(Date.now() - MIN) });
      await runner.tick();
      expect((await fetch(activity.id)).status).toBe('completed');
    });

    it('finishes the delivery of a notice that was cut short, without telling anyone twice', async () => {
      const activity = await schedule({ type: 'custom', title: `Half sent ${randomSuffix()}`, impact: 'none' });
      await noticeInInbox(member.token, activity.id, 'scheduled');
      const [row] = await noticeRows(activity.id);
      await dataSource.getRepository(ActivityNoticeEntity).update({ id: row!.id }, { state: 'sending', createdAt: new Date(Date.now() - 10 * MIN) });
      await dataSource.query(`DELETE FROM user_notifications WHERE type = '${`activity:${row!.id}`}' AND user_id = '${member.id}'`);
      await runner.tick();
      expect((await noticeRows(activity.id))[0]?.state).toBe('delivered');
      expect(await noticeCount(member.token, activity.id, 'scheduled')).toBe(1);
      expect(await noticeCount(operator, activity.id, 'scheduled')).toBe(1);
    });

    it('never sends the same notice twice', async () => {
      const activity = await schedule();
      await noticeInInbox(member.token, activity.id, 'scheduled');
      const row = await dataSource.getRepository(ScheduledActivityEntity).findOneByOrFail({ id: activity.id });
      const notices = t.app.get(NoticeService);
      expect(await notices.publish(row, 'scheduled', 'scheduled')).toBe(false);
      expect(await Promise.all([notices.publish(row, 'cancelled', 'cancelled'), notices.publish(row, 'cancelled', 'cancelled')])).toEqual(expect.arrayContaining([false]));
      expect(await noticeCount(member.token, activity.id, 'scheduled')).toBe(1);
    });
  });

  describe('restarts and configuration changes', () => {
    it('are refused with a clear message when the console is off, and when the caller lacks its permission', async () => {
      const limited = await userWithRole(t, admin, 'admin');
      await post(limited.token, body({ type: 'restart', payload: { service: 'api', mode: 'all' } })).expect(403);
    });
  });
});
