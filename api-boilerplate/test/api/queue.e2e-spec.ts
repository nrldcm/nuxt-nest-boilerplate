import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { resetEnvCache } from '../../dist/config/env.js';
import { NotificationOutboxEntity } from '../../dist/notifications/entities/notification-outbox.entity.js';
import { NOTIFICATION_TRANSPORTS, NotificationsService } from '../../dist/notifications/notifications.service.js';
import { NOTIFICATION_QUEUE } from '../../dist/notifications/queue/queue-port.js';
import { ProviderError } from '../../dist/notifications/providers.js';
import { createUser, uniqueEmail, type TestApp } from '../app.js';
import { createTestApp } from '../app.js';
import { adminToken, waitFor } from './helpers.js';

// The configuration is read once, when the app module is imported: the loop must be on before that.
vi.hoisted(() => {
  process.env.NOTIFICATIONS_RETRY_INTERVAL_MS = '1000';
});

// Runs against a real Redis: E2E_REDIS_URL=redis://127.0.0.1:56390 (a container of its own). E2E_REDIS_CONTAINER names the
// container so the test can stop and start it. Skipped without E2E_REDIS_URL.
const REDIS_URL = process.env.E2E_REDIS_URL;
const CONTAINER = process.env.E2E_REDIS_CONTAINER;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const docker = (...args: string[]) => {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 60_000 });
  if (result.status !== 0) throw new Error(`docker ${args[0]} failed: ${result.stderr}`);
};

interface RedisLike {
  keys(pattern: string): Promise<string[]>;
  type(key: string): Promise<string>;
  get(key: string): Promise<string | null>;
  hgetall(key: string): Promise<Record<string, string>>;
  lrange(key: string, from: number, to: number): Promise<string[]>;
  smembers(key: string): Promise<string[]>;
  zrange(key: string, from: number, to: number, withScores: 'WITHSCORES'): Promise<string[]>;
  xrange(key: string, from: string, to: string): Promise<unknown[]>;
  quit(): Promise<unknown>;
}
type RedisConstructor = new (url: string) => RedisLike;

interface Booted {
  t: TestApp;
  service: NotificationsService;
  /** Ids the providers of this app were asked to send, in order. */
  sent: string[];
}

describe.skipIf(!REDIS_URL)('Redis queue', () => {
  let prefix = '';
  const apps: TestApp[] = [];
  const calls: string[] = [];
  let behave: (id: string, to: string) => Promise<void> = async () => undefined;
  let redis: RedisLike;

  async function boot(): Promise<Booted> {
    process.env.REDIS_URL = REDIS_URL;
    process.env.REDIS_KEY_PREFIX = prefix;
    resetEnvCache();
    const t = await createTestApp();
    apps.push(t);
    const transports = t.app.get(NOTIFICATION_TRANSPORTS);
    transports.email = {
      name: 'resend',
      send: async (message: { id: string; to: string }) => {
        calls.push(message.id);
        await behave(message.id, message.to);
      },
    };
    return { t, service: t.app.get(NotificationsService), sent: calls };
  }

  const rows = (t: TestApp) => t.app.get(DataSource).getRepository(NotificationOutboxEntity);
  const statusOf = async (t: TestApp, id: string) => (await rows(t).findOneBy({ id }))?.status;
  const allSent = (t: TestApp, ids: string[]) => waitFor(async () => ((await Promise.all(ids.map((id) => statusOf(t, id)))).every((s) => s === 'sent') ? true : undefined), 30_000);
  const counts = () => calls.reduce((map, id) => map.set(id, (map.get(id) ?? 0) + 1), new Map<string, number>());
  const message = (to = uniqueEmail('queue'), template = 'new-device-login') => ({
    channel: 'email' as const,
    to,
    template,
    data: { firstName: 'Ana', device: 'Chrome', ip: '1.1.1.1', time: 'now', title: 'News', body: 'Hello' },
  });

  beforeAll(async () => {
    // ioredis is loaded by name so this file compiles before the package is installed.
    const name = 'ioredis';
    const loaded = (await import(name)) as { default?: RedisConstructor };
    redis = new (loaded.default ?? (loaded as unknown as RedisConstructor))(REDIS_URL!);
  });
  afterAll(async () => {
    await redis.quit();
  });
  beforeEach(() => {
    prefix = `e2e${randomUUID().slice(0, 8)}`;
    calls.length = 0;
    behave = async () => undefined;
    delete process.env.NOTIFICATIONS_EMAIL_PER_SECOND;
    delete process.env.NOTIFICATIONS_CONCURRENCY;
  });
  afterEach(async () => {
    for (const t of apps.splice(0)) await t.close();
  });

  it('answers the request before a slow provider answers, then delivers', async () => {
    const { t } = await boot();
    const admin = await adminToken(t);
    const user = await createUser(t, admin);
    behave = () => sleep(3000);
    const started = Date.now();
    await t.http().post('/api/v1/auth/password/forgot').send({ email: user.email }).expect(202);
    expect(Date.now() - started).toBeLessThan(2000);
    const row = await waitFor(async () => (await rows(t).find({ where: { recipient: user.email, template: 'password-reset' } }))[0]);
    expect(await statusOf(t, row.id)).not.toBe('sent');
    await allSent(t, [row.id]);
    expect(counts().get(row.id)).toBe(1);
  });

  it('retries after a provider error, through the queue', async () => {
    const { t, service } = await boot();
    let failed = false;
    behave = async () => {
      if (!failed) {
        failed = true;
        throw new ProviderError('resend', 'busy', true);
      }
    };
    const { id } = await service.send(message());
    const row = await waitFor(async () => {
      const found = await rows(t).findOneBy({ id });
      return found && found.attempts === 1 ? found : undefined;
    });
    expect(row.status).toBe('pending');
    // The row is written first and the retry job right after it.
    await waitFor(async () => ((await t.app.get(NOTIFICATION_QUEUE).state()).delayed >= 1 ? true : undefined));
    // The retry is 30 seconds away; make it due now and the clock (loop or queue) sends it.
    await rows(t).update({ id }, { nextAttemptAt: new Date(Date.now() - 1000) });
    await allSent(t, [id]);
    expect(counts().get(id)).toBe(2);
    expect((await rows(t).findOneBy({ id }))?.attempts).toBe(2);
  }, 60_000);

  it.skipIf(!CONTAINER)('loses and doubles nothing when Redis is stopped while sending and started again', async () => {
    const { t, service } = await boot();
    const before = await service.send(message());
    await allSent(t, [before.id]);
    docker('stop', CONTAINER!);
    try {
      const during = [];
      for (let i = 0; i < 5; i++) during.push((await service.send(message())).id);
      expect(during).toHaveLength(5);
      // The retry loop sends them while Redis is away.
      await allSent(t, during);
    } finally {
      docker('start', CONTAINER!);
    }
    await sleep(2000);
    const after = [];
    for (let i = 0; i < 5; i++) after.push((await service.send(message())).id);
    await allSent(t, after);
    await sleep(1500);
    for (const [id, count] of counts()) expect(count, id).toBe(1);
    expect(calls).toHaveLength(11);
  }, 120_000);

  it('sends each message once when two workers run', async () => {
    const first = await boot();
    const second = await boot();
    behave = () => sleep(50);
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) ids.push((await (i % 2 ? first : second).service.send(message())).id);
    await allSent(first.t, ids);
    await sleep(1500);
    expect(calls).toHaveLength(30);
    for (const id of ids) expect(counts().get(id), id).toBe(1);
  });

  it('finishes after a restart in the middle, each message once', async () => {
    process.env.NOTIFICATIONS_CONCURRENCY = '2';
    const first = await boot();
    behave = () => sleep(400);
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push((await first.service.send(message())).id);
    await sleep(600);
    await first.t.close();
    apps.splice(apps.indexOf(first.t), 1);
    const second = await boot();
    behave = () => sleep(100);
    await allSent(second.t, ids);
    await sleep(1500);
    for (const id of ids) expect(counts().get(id), id).toBe(1);
    expect(calls).toHaveLength(12);
  }, 90_000);

  it('sends a message whose worker died after claiming it, and one that waited past its grace time, each once', async () => {
    process.env.NOTIFICATIONS_CONCURRENCY = '1';
    const { t, service } = await boot();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    behave = () => gate;
    const first = await service.send(message());
    await waitFor(async () => (calls.length === 1 ? true : undefined));
    const claimed = await service.send(message());
    const overdue = await service.send(message());
    // Only Redis has the content now. One row looks claimed by a worker that is gone, the other has passed its time while in line.
    await rows(t).update({ id: claimed.id }, { payload: null, nextAttemptAt: new Date(Date.now() + 6_000) });
    await rows(t).update({ id: overdue.id }, { payload: null, nextAttemptAt: new Date(Date.now() - 5_000) });
    await waitFor(async () => ((await rows(t).findOneBy({ id: overdue.id }))?.lastError === 'waiting_in_queue' ? true : undefined));
    expect(calls).toHaveLength(1);
    release();
    await allSent(t, [first.id, overdue.id, claimed.id]);
    await sleep(1500);
    for (const id of [first.id, overdue.id, claimed.id]) expect(counts().get(id), id).toBe(1);
  }, 60_000);

  it('lets codes overtake a large broadcast', async () => {
    process.env.NOTIFICATIONS_EMAIL_PER_SECOND = '5';
    process.env.NOTIFICATIONS_CONCURRENCY = '1';
    const { t, service } = await boot();
    const broadcast = Array.from({ length: 40 }, () => message(uniqueEmail('news'), 'notification'));
    const results = await service.sendMany(broadcast);
    const code = await service.send({ channel: 'email', to: uniqueEmail('code'), template: 'otp', data: { code: '135790', purpose: 'login', minutes: 5 } });
    await allSent(t, [code.id]);
    const position = calls.indexOf(code.id);
    expect(position).toBeGreaterThanOrEqual(0);
    expect(position).toBeLessThan(8);
    await allSent(t, results.map((r) => r.id));
  }, 60_000);

  it('keeps no code, address or link readable in Redis, and removes finished jobs', async () => {
    const { t, service } = await boot();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    behave = () => gate;
    const secretTo = `hidden.${randomUUID().slice(0, 6)}@example.com`;
    const code = '864209';
    const link = `https://app.example.com/reset-password#token=${randomUUID()}`;
    const a = await service.send({ channel: 'email', to: secretTo, template: 'otp', data: { code, purpose: 'login', minutes: 5 } });
    const b = await service.send({ channel: 'email', to: secretTo, template: 'password-reset', data: { firstName: 'Ana', link } });
    await waitFor(async () => (calls.length >= 2 ? true : undefined));
    const dump = async () => {
      const text: string[] = [];
      for (const key of await redis.keys('*')) {
        const type = await redis.type(key);
        text.push(key);
        if (type === 'string') text.push((await redis.get(key)) ?? '');
        else if (type === 'hash') text.push(JSON.stringify(await redis.hgetall(key)));
        else if (type === 'list') text.push(JSON.stringify(await redis.lrange(key, 0, -1)));
        else if (type === 'set') text.push(JSON.stringify(await redis.smembers(key)));
        else if (type === 'zset') text.push(JSON.stringify(await redis.zrange(key, 0, -1, 'WITHSCORES')));
        else if (type === 'stream') text.push(JSON.stringify(await redis.xrange(key, '-', '+')));
      }
      return text.join('\n');
    };
    const during = await dump();
    expect(during).toContain(prefix);
    expect(during).not.toContain(code);
    expect(during).not.toContain(secretTo);
    expect(during).not.toContain(link.split('#token=')[1]!);
    release();
    await allSent(t, [a.id, b.id]);
    await sleep(500);
    const after = await redis.keys(`${prefix}:*:m-*`);
    expect(after).toEqual([]);
    const final = await dump();
    expect(final).not.toContain(code);
    expect(final).not.toContain(secretTo);
  });

  it('shows the queue in the readiness check without failing it', async () => {
    const { t } = await boot();
    const res = await t.http().get('/api/health/ready').expect(200);
    expect(res.body.details.notification_queue).toMatchObject({ status: 'up', queue: 'up', worker: true });
  });
});
