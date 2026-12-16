import { DataSource } from 'typeorm';
import { ConfigValueEntity } from '../../dist/system/entities/config-value.entity.js';
import { bearer, createTestApp, roleId, type TestApp } from '../app.js';
import { adminToken, randomSuffix, userWithRole, waitFor, type TestUser } from './helpers.js';

const SECRET = 'Sup3r-Secret-Token-value-9f8e7d6c5b4a';

interface Item {
  key: string;
  source: string;
  value: string | null;
  isSet: boolean;
  hint: { fingerprint: string; last4: string | null } | null;
  bootstrap: boolean;
  restartRequired: boolean;
  reload: string;
  type: string;
}

describe('system console: configuration', () => {
  let t: TestApp;
  let admin: string;
  let operator: string;
  let developer: TestUser;
  let member: TestUser;

  const put = (token: string, body: object, headers: Record<string, string> = {}) => t.http().put('/api/v1/system/config').set(bearer(token)).set(headers).send(body);
  const list = async (token = operator) => (await t.http().get('/api/v1/system/config').set(bearer(token)).expect(200)).body as { version: number; items: Item[] };
  const item = async (key: string) => (await list()).items.find((i) => i.key === key)!;
  const change = (key: string, value: string | null, reason = 'Tuning for the test run') => put(operator, { reason, changes: [{ key, value }] });

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    operator = (await userWithRole(t, admin, 'developer')).token;
    developer = await userWithRole(t, admin, 'developer');
    member = await userWithRole(t, admin, 'admin');
  });
  afterAll(async () => {
    await change('LOGIN_LOCKOUT_MINUTES', null, 'Cleaning up after the test run');
    await change('METRICS_TOKEN', null, 'Cleaning up after the test run');
    await change('MFA_ISSUER', null, 'Cleaning up after the test run');
    await t.close();
  });

  describe('access', () => {
    it('needs a signed-in user with the system permissions', async () => {
      await t.http().get('/api/v1/system/config').expect(401);
      for (const [method, path] of [
        ['get', '/api/v1/system/config'],
        ['get', '/api/v1/system/status'],
        ['get', '/api/v1/system/instances'],
        ['get', '/api/v1/system/config/versions'],
      ] as const) {
        await t.http()[method](path).set(bearer(member.token)).expect(403);
      }
      await put(member.token, { reason: 'Not allowed to do this', changes: [{ key: 'LOGIN_LOCKOUT_MINUTES', value: '20' }] }).expect(403);
      await t.http().post('/api/v1/system/restart').set(bearer(member.token)).send({ service: 'api', mode: 'all', reason: 'Not allowed to do this' }).expect(403);
    });

    it('is closed to a super admin, who cannot open it with a role or a policy either', async () => {
      for (const path of ['config', 'status', 'instances', 'config/versions', 'activities']) {
        await t.http().get(`/api/v1/system/${path}`).set(bearer(admin)).expect(403);
      }
      await put(admin, { reason: 'Not allowed to do this', changes: [{ key: 'LOGIN_LOCKOUT_MINUTES', value: '20' }] }).expect(403);
      await t.http().post('/api/v1/system/restart').set(bearer(admin)).send({ service: 'api', mode: 'all', reason: 'Not allowed to do this' }).expect(403);
      for (const permission of ['system:*', 'system:config:write', 'system:schedule']) {
        await t.http().post('/api/v1/roles').set(bearer(admin)).send({ name: `sneaky-${randomSuffix()}`, level: 10, grants: [{ permission }] }).expect(403);
        await t.http().post('/api/v1/policies').set(bearer(admin)).send({ name: `sneaky-${randomSuffix()}`, effect: 'allow', actions: [permission] }).expect(403);
      }
      const me = (await t.http().get('/api/v1/auth/me').set(bearer(admin)).expect(200)).body;
      const developerRole = await roleId(t, admin, 'developer');
      await t.http().put(`/api/v1/users/${me.id}/roles`).set(bearer(admin)).send({ roleIds: [...me.roles.map((r: { id: string }) => r.id), developerRole] }).expect(403);
      await t.http().get('/api/v1/system/config').set(bearer(admin)).expect(403);
    });

    it('works for the developer role', async () => {
      await t.http().get('/api/v1/system/config').set(bearer(developer.token)).expect(200);
      const res = await put(developer.token, { reason: 'Developer tuning the lockout', changes: [{ key: 'LOGIN_LOCKOUT_MINUTES', value: '21' }] }).expect(200);
      expect(res.body.createdBy.id).toBe(developer.id);
      await change('LOGIN_LOCKOUT_MINUTES', null).expect(200);
    });

    it('reports the console state', async () => {
      const res = await t.http().get('/api/v1/system/status').set(bearer(operator)).expect(200);
      expect(res.body).toMatchObject({ approvals: 1, ipRestricted: false, safeMode: { active: false, reason: null, keys: [] } });
      expect(res.body.restart.available).toBe(false);
      expect(res.body.restart.reason).toContain('Restarts are turned off');
    });
  });

  describe('listing', () => {
    it('shows each key with its source, reload type and bootstrap flag', async () => {
      const { items } = await list();
      expect(await item('LOGIN_MAX_ATTEMPTS')).toMatchObject({ source: 'env', value: '3', bootstrap: false, reload: 'restart', type: 'int' });
      expect(await item('DB_HOST')).toMatchObject({ bootstrap: true });
      expect(await item('SCHEDULE_MISSED_GRACE_MINUTES')).toMatchObject({ source: 'default', value: '30', reload: 'hot' });
      expect(items.filter((i) => i.bootstrap).map((i) => i.key)).toEqual(expect.arrayContaining(['CONFIG_MASTER_KEY', 'SYSTEM_CONSOLE_ENABLED', 'PORT', 'NODE_ENV', 'JWT_ACCESS_SECRET']));
    });

    it('never returns the value of a secret, bootstrap or not', async () => {
      const body = JSON.stringify(await list());
      for (const secret of ['test-access-secret', 'App_dev_Passw0rd', 'app_dev_password', 'test-config-master-key', 'test-otp-pepper', 'test-mfa-encryption-key']) {
        expect(body).not.toContain(secret);
      }
      const jwt = await item('JWT_ACCESS_SECRET');
      expect(jwt).toMatchObject({ value: null, isSet: true, hint: null, bootstrap: true });
      const pepper = await item('OTP_PEPPER');
      expect(pepper.value).toBeNull();
      expect(pepper.hint?.fingerprint).toMatch(/^[0-9a-f]{8}$/);
    });

    it('lists the web keys without a value until one is set', async () => {
      const res = await t.http().get('/api/v1/system/config').query({ service: 'web' }).set(bearer(operator)).expect(200);
      expect(res.body.items.map((i: Item) => i.key)).toContain('upstreamTimeoutMs');
      expect(res.body.items.every((i: Item) => i.source === 'default')).toBe(true);
    });
  });

  describe('changing values', () => {
    it('saves a valid change with the previous value, and marks the key as waiting for a restart', async () => {
      const res = await change('LOGIN_LOCKOUT_MINUTES', '45').expect(200);
      expect(res.body).toMatchObject({ status: 'applied', service: 'api', reason: 'Tuning for the test run', restoredFromVersion: null });
      expect(res.body.changes).toEqual([{ key: 'LOGIN_LOCKOUT_MINUTES', secret: false, from: '15', to: '45' }]);
      expect(res.body.createdBy.name).toBeTruthy();
      expect(await item('LOGIN_LOCKOUT_MINUTES')).toMatchObject({ source: 'override', value: '45', restartRequired: true });
    });

    it('applies a hot key without a restart', async () => {
      await change('SCHEDULE_MISSED_GRACE_MINUTES', '20').expect(200);
      expect(await item('SCHEDULE_MISSED_GRACE_MINUTES')).toMatchObject({ source: 'override', value: '20', restartRequired: false });
      await change('SCHEDULE_MISSED_GRACE_MINUTES', null).expect(200);
    });

    it('removes an override with null and falls back to the environment', async () => {
      await change('LOGIN_LOCKOUT_MINUTES', '46').expect(200);
      const res = await change('LOGIN_LOCKOUT_MINUTES', null).expect(200);
      expect(res.body.changes[0]).toMatchObject({ from: '46', to: '15' });
      expect(await item('LOGIN_LOCKOUT_MINUTES')).toMatchObject({ source: 'env', value: '15' });
    });

    it('refuses a value that does not parse, naming the key and saving nothing', async () => {
      const before = (await list()).version;
      const res = await change('LOGIN_LOCKOUT_MINUTES', 'soon').expect(400);
      expect(res.body.errorCode).toBe('config_invalid');
      expect(res.body.violations).toEqual([{ key: 'LOGIN_LOCKOUT_MINUTES', message: 'must be a whole number' }]);
      expect((await change('LOGIN_LOCKOUT_MINUTES', '5000').expect(400)).body.violations[0].key).toBe('LOGIN_LOCKOUT_MINUTES');
      expect((await change('ACCESS_TOKEN_TTL', 'forever').expect(400)).body.violations[0].key).toBe('ACCESS_TOKEN_TTL');
      expect((await change('EMAIL_PROVIDER', 'carrier-pigeon').expect(400)).body.violations[0].key).toBe('EMAIL_PROVIDER');
      expect((await list()).version).toBe(before);
      expect(await item('LOGIN_LOCKOUT_MINUTES')).toMatchObject({ source: 'env' });
    });

    it('refuses a change that would break another setting', async () => {
      const res = await change('EMAIL_PROVIDER', 'resend').expect(400);
      expect(res.body.violations).toEqual([{ key: 'RESEND_API_KEY', message: 'required when EMAIL_PROVIDER=resend' }]);
    });

    it('refuses bootstrap and unknown keys', async () => {
      const bootstrap = await change('DB_HOST', 'elsewhere').expect(400);
      expect(bootstrap.body.violations[0].message).toContain('cannot be changed here');
      expect((await change('CONFIG_MASTER_KEY', 'x'.repeat(40)).expect(400)).body.violations[0].key).toBe('CONFIG_MASTER_KEY');
      expect((await change('SYSTEM_CONSOLE_ENABLED', 'false').expect(400)).body.errorCode).toBe('config_invalid');
      expect((await change('NOT_A_KEY', '1').expect(400)).body.violations[0].message).toBe('is not a configurable key');
      expect((await change('__proto__', '1').expect(400)).body.errorCode).toBe('config_invalid');
    });

    it('refuses an empty change, a repeat of the current value, a duplicate key and extra fields', async () => {
      await put(operator, { reason: 'Nothing to do here', changes: [] }).expect(400);
      expect((await change('LOGIN_MAX_ATTEMPTS', '3').expect(400)).body.errorCode).toBe('no_changes');
      await put(operator, { reason: 'Twice in one request', changes: [{ key: 'LOGIN_LOCKOUT_MINUTES', value: '1' }, { key: 'LOGIN_LOCKOUT_MINUTES', value: '2' }] }).expect(400);
      await put(operator, { reason: 'An extra field', changes: [{ key: 'LOGIN_LOCKOUT_MINUTES', value: '9', service: 'web' }] }).expect(400);
      await put(operator, { reason: 'x', changes: [{ key: 'LOGIN_LOCKOUT_MINUTES', value: '9' }] }).expect(400);
      expect((await change('MFA_ISSUER', 'Line\nBreak').expect(400)).body.violations[0].message).toContain('control');
    });

    it('validates the web keys one by one', async () => {
      const res = await put(operator, { service: 'web', reason: 'Slower upstream', changes: [{ key: 'upstreamTimeoutMs', value: '20000' }] }).expect(200);
      expect(res.body.service).toBe('web');
      await put(operator, { service: 'web', reason: 'Far too fast', changes: [{ key: 'upstreamTimeoutMs', value: '5' }] }).expect(400);
      await put(operator, { service: 'web', reason: 'Wrong service', changes: [{ key: 'LOGIN_MAX_ATTEMPTS', value: '4' }] }).expect(400);
      await put(operator, { service: 'web', reason: 'Cleaning up the web key', changes: [{ key: 'upstreamTimeoutMs', value: null }] }).expect(200);
    });
  });

  describe('secrets', () => {
    it('are write-only: no response, history, diff, audit entry, notification or database row shows the value', async () => {
      const set = await change('METRICS_TOKEN', SECRET).expect(200);
      const [entry] = set.body.changes;
      expect(entry).toMatchObject({ key: 'METRICS_TOKEN', secret: true, from: null });
      expect(entry.to).toMatch(/^[0-9a-f]{8}$/);

      const shown = await item('METRICS_TOKEN');
      expect(shown).toMatchObject({ source: 'override', value: null, isSet: true, restartRequired: true });
      expect(shown.hint).toEqual({ fingerprint: entry.to, last4: SECRET.slice(-4) });

      const rotated = await change('METRICS_TOKEN', `${SECRET}-rotated-value`).expect(200);
      expect(rotated.body.changes[0].from).toBe(entry.to);

      const history = await t.http().get('/api/v1/system/config/versions').set(bearer(operator)).expect(200);
      const diff = await t.http().get(`/api/v1/system/config/versions/${rotated.body.id}/diff`).query({ against: 'current' }).set(bearer(operator)).expect(200);
      const trail = await t.http().get('/api/v1/audit-trail').query({ action: 'system:config-change', limit: 50 }).set(bearer(operator)).expect(200);
      const logs = await t.http().get('/api/v1/audit-logs').query({ limit: 100 }).set(bearer(operator)).expect(200);
      await waitFor(async () => {
        const inbox = await t.http().get('/api/v1/notifications').set(bearer(operator)).expect(200);
        return (inbox.body.items as { type: string }[]).some((n) => n.type === 'system.config-change') ? inbox.body : undefined;
      });
      const inbox = JSON.stringify((await t.http().get('/api/v1/notifications').set(bearer(operator)).expect(200)).body);
      const everything = JSON.stringify([set.body, rotated.body, history.body, diff.body, trail.body, logs.body, inbox]);
      expect(everything).not.toContain(SECRET);
      expect(everything).not.toContain('rotated-value');
      expect(trail.body.items.length).toBeGreaterThan(0);

      const rows = await t.app.get(DataSource).getRepository(ConfigValueEntity).find({ where: { key: 'METRICS_TOKEN' } });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ value: null, last4: 'alue' });
      expect(rows[0]!.valueEnc).toMatch(/^v1\./);
      expect(JSON.stringify(rows)).not.toContain(SECRET);
    });

    it('are not echoed in validation errors', async () => {
      const res = await change('METRICS_TOKEN', 'short').expect(400);
      expect(res.body.violations).toEqual([{ key: 'METRICS_TOKEN', message: 'must be at least 16 characters' }]);
      const reject = await put(operator, { reason: 'A secret in the wrong key', changes: [{ key: 'MFA_ISSUER', value: SECRET }, { key: 'EMAIL_PROVIDER', value: SECRET }] }).expect(400);
      expect(JSON.stringify(reject.body)).not.toContain(SECRET);
    });

    it('are not reported as a change when the value is the same', async () => {
      const current = `${SECRET}-rotated-value`;
      expect((await change('METRICS_TOKEN', current).expect(400)).body.errorCode).toBe('no_changes');
    });
  });

  describe('history and restore', () => {
    it('lists versions newest first with who, why and the diff, and pages with before', async () => {
      const page = await t.http().get('/api/v1/system/config/versions').query({ limit: 2 }).set(bearer(operator)).expect(200);
      expect(page.body.items).toHaveLength(2);
      expect(page.body.items[0].version).toBeGreaterThan(page.body.items[1].version);
      expect(page.body.items[0]).toMatchObject({ createdBy: { name: expect.any(String) }, reason: expect.any(String), changes: expect.any(Array) });
      expect(page.body.nextBefore).toBe(page.body.items[1].version);
      const next = await t.http().get('/api/v1/system/config/versions').query({ limit: 2, before: page.body.nextBefore }).set(bearer(operator)).expect(200);
      expect(next.body.items[0].version).toBeLessThan(page.body.nextBefore);
      const applied = await t.http().get('/api/v1/system/config/versions').query({ status: 'applied', limit: 100 }).set(bearer(operator)).expect(200);
      expect(applied.body.items.every((v: { status: string }) => v.status === 'applied')).toBe(true);
      await t.http().get('/api/v1/system/config/versions/00000000-0000-4000-8000-000000000000').set(bearer(operator)).expect(404);
    });

    it('restores an old version as a new one, secrets included, and never rewrites history', async () => {
      const first = (await change('MFA_ISSUER', `Issuer ${randomSuffix()}`).expect(200)).body;
      const second = (await change('MFA_ISSUER', `Other ${randomSuffix()}`).expect(200)).body;
      await change('METRICS_TOKEN', `${SECRET}-third-value`).expect(200);

      const preview = await t.http().get(`/api/v1/system/config/versions/${first.id}/diff`).query({ against: 'current' }).set(bearer(operator)).expect(200);
      const keys = preview.body.changes.map((c: { key: string }) => c.key);
      expect(keys).toEqual(expect.arrayContaining(['MFA_ISSUER', 'METRICS_TOKEN']));

      const restored = await t.http().post(`/api/v1/system/config/versions/${first.id}/restore`).set(bearer(operator)).send({ reason: 'The newer values were wrong' }).expect(201);
      expect(restored.body).toMatchObject({ status: 'applied', restoredFromVersion: first.version });
      expect(restored.body.version).toBeGreaterThan(second.version + 1);
      expect(await item('MFA_ISSUER')).toMatchObject({ value: first.changes[0].to });
      const metrics = await item('METRICS_TOKEN');
      expect(metrics.hint?.fingerprint).toBe(restored.body.changes.find((c: { key: string }) => c.key === 'METRICS_TOKEN').to);
      const original = await t.http().get(`/api/v1/system/config/versions/${first.id}`).set(bearer(operator)).expect(200);
      expect(original.body.changes).toEqual(first.changes);
      expect(JSON.stringify(restored.body)).not.toContain(SECRET);
    });

    it('refuses to restore a version that was never applied or would change nothing', async () => {
      const latest = (await t.http().get('/api/v1/system/config/versions').query({ limit: 1 }).set(bearer(operator)).expect(200)).body.items[0];
      expect((await t.http().post(`/api/v1/system/config/versions/${latest.id}/restore`).set(bearer(operator)).send({ reason: 'Same as now' }).expect(400)).body.errorCode).toBe('no_changes');
      await t.http().post(`/api/v1/system/config/versions/${latest.id}/restore`).set(bearer(operator)).send({}).expect(400);
    });

    it('audits every change with its diff', async () => {
      const trail = await t.http().get('/api/v1/audit-trail').query({ action: 'system:config-restore' }).set(bearer(operator)).expect(200);
      expect(trail.body.items[0]).toMatchObject({ action: 'system:config-restore', outcome: 'success', resourceType: 'system' });
    });
  });

  describe('step-up', () => {
    it('is required for every change when the policy asks for it', async () => {
      const policy = (required: boolean) => {
        const context = { required, allowedMethods: ['sms', 'email', 'totp', 'backup'] };
        return t.http().put('/api/v1/settings').set(bearer(admin)).send({ security: { mfa: { contexts: { sensitive: context } } } }).expect(200);
      };
      await policy(true);
      try {
        const version = (await t.http().get('/api/v1/system/config/versions').query({ limit: 1 }).set(bearer(operator)).expect(200)).body.items[0];
        const fresh = await t.http().post('/api/v1/system/restart').set(bearer(operator)).send({ service: 'api', mode: 'all', reason: 'Checking the guard' });
        const attempts = [
          await put(operator, { reason: 'Without a second factor', changes: [{ key: 'LOGIN_LOCKOUT_MINUTES', value: '19' }] }),
          await t.http().post(`/api/v1/system/config/versions/${version.id}/restore`).set(bearer(operator)).send({ reason: 'Without a second factor' }),
          await t.http().post(`/api/v1/system/config/versions/${version.id}/approve`).set(bearer(operator)),
          await t.http().post(`/api/v1/system/config/versions/${version.id}/reject`).set(bearer(operator)).send({ reason: 'Without a second factor' }),
          fresh,
        ];
        for (const res of attempts) {
          expect(res.status).toBe(403);
          expect(['step_up_required', 'mfa_method_unavailable']).toContain(res.body.errorCode);
        }
        expect((await item('LOGIN_LOCKOUT_MINUTES')).source).toBe('env');
      } finally {
        await policy(false);
      }
    });
  });

  describe('restart', () => {
    it('is refused with a clear message when nothing supervises the process', async () => {
      const res = await t.http().post('/api/v1/system/restart').set(bearer(operator)).send({ service: 'api', mode: 'rolling', reason: 'Picking up the new settings' }).expect(409);
      expect(res.body.errorCode).toBe('restart_unsupervised');
      expect(res.body.message).toContain('Restarts are turned off');
      const instances = await t.http().get('/api/v1/system/instances').set(bearer(operator)).expect(200);
      expect(instances.body.restart).toMatchObject({ available: false });
    });

    it('validates the request', async () => {
      const send = (body: object) => t.http().post('/api/v1/system/restart').set(bearer(operator)).send(body);
      await send({ service: 'api', mode: 'single', reason: 'No instance named' }).expect(400);
      await send({ service: 'api', mode: 'all', instanceId: '00000000-0000-4000-8000-000000000000', reason: 'Named but not single' }).expect(400);
      await send({ service: 'api', mode: 'sideways', reason: 'Not a mode' }).expect(400);
      await send({ service: 'api', mode: 'all', reason: 'x' }).expect(400);
      await send({ service: 'api', mode: 'all', reason: 'A command smuggled in', command: 'rm -rf /' }).expect(400);
    });

    it('lists this instance as online', async () => {
      const res = await t.http().get('/api/v1/system/instances').set(bearer(operator)).expect(200);
      const current = res.body.items.find((i: { current: boolean }) => i.current);
      expect(current).toMatchObject({ service: 'api', status: 'online', pid: process.pid });
      expect(current.memoryMb).toBeGreaterThan(0);
    });
  });
});
