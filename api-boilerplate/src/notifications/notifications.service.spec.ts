import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { Env } from '../config/env.js';
import type { SettingsService } from '../settings/settings.service.js';
import { NotificationsService, OTP_CODE_LIFETIME_MS, WAITING_IN_QUEUE, backoffMs, buildTransports, routeSms, type Transports } from './notifications.service.js';
import { ProviderError, type EmailProvider, type SmsProvider } from './providers.js';
import { openContent, sealKey } from './queue/message-seal.js';
import type { NotificationQueue, QueueJob } from './queue/queue-port.js';

type Row = Record<string, any>;

class FakeOutbox {
  rows: Row[] = [];
  insert = vi.fn(async (row: Row | Row[]) => {
    for (const one of Array.isArray(row) ? row : [row]) this.rows.push({ createdAt: new Date(), ...one });
  });
  update = vi.fn(async (criteria: Row, changes: Row) => {
    const ids: string[] = Array.isArray(criteria.id?.value) ? criteria.id.value : [criteria.id];
    for (const row of this.rows.filter((r) => ids.includes(r.id))) Object.assign(row, changes);
  });
  insertedBatches: number[] = [];
  findOneBy = vi.fn(async (where: { id: string }) => {
    const row = this.rows.find((r) => r.id === where.id);
    return row ? { ...row } : null;
  });
  delete = vi.fn(async () => undefined);
  find = vi.fn(async (options: { where: { nextAttemptAt: { value: Date } } }) =>
    this.rows.filter((r) => r.status === 'pending' && r.nextAttemptAt && r.nextAttemptAt <= options.where.nextAttemptAt.value).map((r) => ({ ...r })),
  );
  createQueryBuilder() {
    const state: Row = {};
    const qb = {
      update: () => qb,
      set: (values: Row) => ((state.values = values), qb),
      where: (_sql: string, params: Row) => ((state.id = params.id), qb),
      andWhere: (_sql: string, params: Row) => ((state.at = params.at ?? state.at), qb),
      updateEntity: () => qb,
      execute: async () => {
        const row = this.rows.find((r) => r.id === state.id && r.status === 'pending' && +r.nextAttemptAt === +state.at);
        if (row) Object.assign(row, state.values);
        return { affected: row ? 1 : 0 };
      },
    };
    return qb;
  }
}

const email = (impl?: () => Promise<void>) => ({ name: 'resend', send: vi.fn(impl ?? (async () => undefined)) }) as unknown as EmailProvider & { send: ReturnType<typeof vi.fn> };
const smsProvider = (name: 'semaphore' | 'twilio', impl?: () => Promise<void>) =>
  ({ name, send: vi.fn(impl ?? (async () => undefined)) }) as unknown as SmsProvider & { send: ReturnType<typeof vi.fn> };

class FakeQueue implements NotificationQueue {
  jobs: QueueJob[] = [];
  down = false;
  add = vi.fn(async (jobs: QueueJob[]) => {
    if (this.down) throw new Error('Redis does not answer');
    this.jobs.push(...jobs);
  });
  startWorker = vi.fn(async () => undefined);
  has = vi.fn(async (_channel: string, id: string, attempt: number) => {
    if (this.down) throw new Error('Redis does not answer');
    return this.jobs.some((job) => job.id === id && job.attempt === attempt);
  });
  state = vi.fn(async () => ({ up: !this.down, worker: true, waiting: this.jobs.length, active: 0, delayed: 0, failed: 0 }));
  close = vi.fn(async () => undefined);
}

const PEPPER = 'p'.repeat(40);

function setup(options: { transports: Transports; store?: boolean; countries?: string[]; disabled?: string[]; maxAttempts?: number; queue?: FakeQueue }) {
  const outbox = new FakeOutbox();
  const settings = { featureState: vi.fn(async (key: string) => ({ enabled: !(options.disabled ?? []).includes(key) })) };
  const values: Record<string, unknown> = {
    NOTIFICATIONS_STORE_CONTENT: options.store ?? true,
    SMS_ALLOWED_COUNTRIES: options.countries ?? ['PH', 'US'],
    NOTIFICATIONS_RETRY_INTERVAL_MS: 0,
    NOTIFICATIONS_MAX_ATTEMPTS: options.maxAttempts ?? 3,
    NODE_ENV: 'test',
    OTP_PEPPER: PEPPER,
  };
  const service = new NotificationsService(
    { getRepository: () => outbox } as unknown as DataSource,
    settings as unknown as SettingsService,
    { get: (key: string) => values[key] } as unknown as ConfigService<Env, true>,
    options.transports,
    options.queue ?? null,
  );
  return { service, outbox, settings };
}

const otp = { template: 'otp', data: { code: '123456', purpose: 'login', minutes: 5 } };

describe('routing', () => {
  const semaphore = smsProvider('semaphore');
  const twilio = smsProvider('twilio');

  it('sends +63 numbers through Semaphore first, other countries through Twilio first', () => {
    expect(routeSms([twilio, semaphore], '+639171234567').map((p) => p.name)).toEqual(['semaphore', 'twilio']);
    expect(routeSms([semaphore, twilio], '+14155552671').map((p) => p.name)).toEqual(['twilio', 'semaphore']);
  });

  it('keeps a single configured provider whatever the country', () => {
    expect(routeSms([twilio], '+639171234567').map((p) => p.name)).toEqual(['twilio']);
  });

  it('backs off exponentially up to an hour', () => {
    expect([1, 2, 3, 4].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 240_000]);
    expect(backoffMs(30)).toBe(3_600_000);
  });

  it('builds the transports from the environment', () => {
    const built = buildTransports({ EMAIL_PROVIDER: 'sendgrid', SENDGRID_API_KEY: 'k', EMAIL_FROM: 'a@example.com', SMS_PROVIDERS: ['semaphore', 'twilio', 'outbox'], SEMAPHORE_API_KEY: 'k', TWILIO_ACCOUNT_SID: 'AC', TWILIO_AUTH_TOKEN: 't', TWILIO_FROM: '+1' } as unknown as Env);
    expect(built.email.name).toBe('sendgrid');
    expect(built.sms.map((p) => p.name)).toEqual(['semaphore', 'twilio', 'outbox']);
  });
});

describe('NotificationsService.send', () => {
  it('delivers an email and records it as sent', async () => {
    const provider = email();
    const { service, outbox } = setup({ transports: { email: provider, sms: [] } });
    const result = await service.send({ channel: 'email', to: 'ana@example.com', template: 'otp', data: otp.data }, { wait: true });
    expect(result).toMatchObject({ status: 'sent', provider: 'resend' });
    expect(provider.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'ana@example.com', subject: 'Your verification code' }));
    expect(outbox.rows[0]).toMatchObject({ status: 'sent', attempts: 1, lastError: null, nextAttemptAt: null });
  });

  it('keeps the code out of the subject', async () => {
    const provider = email();
    const { service } = setup({ transports: { email: provider, sms: [] } });
    await service.send({ channel: 'email', to: 'ana@example.com', ...otp });
    expect(provider.send.mock.calls[0]![0].subject).not.toContain('123456');
  });

  it('stores no content when NOTIFICATIONS_STORE_CONTENT is off', async () => {
    const { service, outbox } = setup({ transports: { email: email(), sms: [] }, store: false });
    await service.send({ channel: 'email', to: 'ana@example.com', ...otp });
    expect(outbox.rows[0]).toMatchObject({ body: null, payload: null });
  });

  it('stores the rendered body when it is on', async () => {
    const { service, outbox } = setup({ transports: { email: email(), sms: [] }, store: true });
    await service.send({ channel: 'email', to: 'ana@example.com', ...otp });
    expect(outbox.rows[0]!.payload).toEqual(otp.data);
    expect(outbox.rows[0]!.body).toContain('123456');
  });

  it('refuses SMS to a country that is not allowed without calling a provider', async () => {
    const provider = smsProvider('twilio');
    const { service, outbox } = setup({ transports: { email: email(), sms: [provider] }, countries: ['PH'] });
    const result = await service.send({ channel: 'sms', to: '+14155552671', ...otp });
    expect(result).toMatchObject({ status: 'failed', error: 'country_not_allowed' });
    expect(provider.send).not.toHaveBeenCalled();
    expect(outbox.rows[0]).toMatchObject({ status: 'failed', lastError: 'country_not_allowed' });
  });

  it('fails over to the next SMS provider and records the one that delivered', async () => {
    const semaphore = smsProvider('semaphore', async () => {
      throw new ProviderError('semaphore', 'down', true);
    });
    const twilio = smsProvider('twilio');
    const { service, outbox } = setup({ transports: { email: email(), sms: [semaphore, twilio] } });
    const result = await service.send({ channel: 'sms', to: '+639171234567', ...otp });
    expect(result).toMatchObject({ status: 'sent', provider: 'twilio' });
    expect(semaphore.send).toHaveBeenCalledTimes(1);
    expect(outbox.rows[0]).toMatchObject({ status: 'sent', provider: 'twilio' });
  });

  it('does not retry an OTP that failed', async () => {
    const provider = email(async () => {
      throw new ProviderError('resend', 'down', true);
    });
    const { service, outbox } = setup({ transports: { email: provider, sms: [] } });
    const result = await service.send({ channel: 'email', to: 'ana@example.com', ...otp });
    expect(result.status).toBe('failed');
    expect(outbox.rows[0]).toMatchObject({ status: 'failed', nextAttemptAt: null });
  });

  it('fails an OTP at once when the channel is switched off', async () => {
    const provider = email();
    const { service, outbox } = setup({ transports: { email: provider, sms: [] }, disabled: ['notifications.email'] });
    const result = await service.send({ channel: 'email', to: 'ana@example.com', ...otp });
    expect(result).toMatchObject({ status: 'failed', error: 'feature_disabled' });
    expect(provider.send).not.toHaveBeenCalled();
    expect(outbox.rows[0]!.status).toBe('failed');
  });

  it('queues other messages while the channel is switched off, then sends them when it returns', async () => {
    const provider = email();
    const disabled = ['notifications.email'];
    const { service, outbox, settings } = setup({ transports: { email: provider, sms: [] }, disabled });
    const result = await service.send({ channel: 'email', to: 'ana@example.com', template: 'new-device-login', data: { firstName: 'Ana', device: 'Chrome', ip: '1.1.1.1', time: 'now' } });
    expect(result.status).toBe('pending');
    expect(provider.send).not.toHaveBeenCalled();

    const later = new Date(Date.now() + 120_000);
    expect(await service.tick(later)).toBe(1);
    expect(provider.send).not.toHaveBeenCalled();
    disabled.length = 0;
    settings.featureState.mockImplementation(async () => ({ enabled: true }));
    expect(await service.tick(new Date(later.getTime() + 120_000))).toBe(1);
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(outbox.rows[0]!.status).toBe('sent');
  });
});

describe('NotificationsService retries', () => {
  const message = { channel: 'email' as const, to: 'ana@example.com', template: 'new-device-login', data: { firstName: 'Ana', device: 'Chrome', ip: '1.1.1.1', time: 'now' } };

  it('retries a transient failure with backoff and gives up after the maximum', async () => {
    const provider = email(async () => {
      throw new ProviderError('resend', 'busy', true);
    });
    const { service, outbox } = setup({ transports: { email: provider, sms: [] }, maxAttempts: 3 });
    const result = await service.send(message, { wait: true });
    expect(result.status).toBe('pending');
    expect(outbox.rows[0]).toMatchObject({ attempts: 1, status: 'pending' });
    const firstDue = outbox.rows[0]!.nextAttemptAt as Date;
    expect(firstDue.getTime() - Date.now()).toBeGreaterThan(25_000);
    expect(firstDue.getTime() - Date.now()).toBeLessThanOrEqual(30_000);

    await service.tick(new Date(Date.now() + 40_000));
    expect(outbox.rows[0]).toMatchObject({ attempts: 2, status: 'pending' });
    await service.tick(new Date(Date.now() + 200_000));
    expect(outbox.rows[0]).toMatchObject({ attempts: 3, status: 'failed', nextAttemptAt: null });
    expect(provider.send).toHaveBeenCalledTimes(3);
  });

  it('does not retry a permanent failure', async () => {
    const provider = email(async () => {
      throw new ProviderError('resend', 'invalid address', false);
    });
    const { service, outbox } = setup({ transports: { email: provider, sms: [] } });
    await service.send(message, { wait: true });
    expect(outbox.rows[0]).toMatchObject({ status: 'failed', attempts: 1 });
  });

  it('delivers on the retry after a transient failure', async () => {
    let calls = 0;
    const provider = email(async () => {
      if (++calls === 1) throw new ProviderError('resend', 'busy', true);
    });
    const { service, outbox } = setup({ transports: { email: provider, sms: [] } });
    await service.send(message, { wait: true });
    await service.tick(new Date(Date.now() + 60_000));
    expect(outbox.rows[0]).toMatchObject({ status: 'sent', attempts: 2 });
  });

  it('re-renders from the stored payload when the content is not in memory', async () => {
    const provider = email();
    const { service, outbox } = setup({ transports: { email: provider, sms: [] } });
    outbox.rows.push({ id: 'old', channel: 'email', template: message.template, recipient: message.to, payload: message.data, status: 'pending', attempts: 1, nextAttemptAt: new Date(Date.now() - 1000), createdAt: new Date() });
    await service.tick();
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(outbox.rows[0]!.status).toBe('sent');
  });

  it('fails a retry whose content was not retained', async () => {
    const { service, outbox } = setup({ transports: { email: email(), sms: [] }, store: false });
    outbox.rows.push({ id: 'old', channel: 'email', template: message.template, recipient: message.to, payload: null, status: 'pending', attempts: 1, nextAttemptAt: new Date(Date.now() - 1000), createdAt: new Date() });
    await service.tick();
    expect(outbox.rows[0]).toMatchObject({ status: 'failed', lastError: 'content_not_retained' });
  });

  it('lets only one worker claim a due row', async () => {
    const provider = email();
    const { service, outbox } = setup({ transports: { email: provider, sms: [] } });
    outbox.rows.push({ id: 'r1', channel: 'email', template: message.template, recipient: message.to, payload: message.data, status: 'pending', attempts: 0, nextAttemptAt: new Date(Date.now() - 1000), createdAt: new Date() });
    const [a, b] = await Promise.all([service.tick(), service.tick()]);
    expect(a + b).toBe(1);
    expect(provider.send).toHaveBeenCalledTimes(1);
  });
});

describe('NotificationsService with the Redis queue', () => {
  const alert = { channel: 'email' as const, to: 'ana@example.com', template: 'new-device-login', data: { firstName: 'Ana', device: 'Chrome', ip: '1.1.1.1', time: 'now' } };
  const key = sealKey(PEPPER);
  const jobAt = (queue: FakeQueue, index = 0) => queue.jobs[index]!;

  function queued(options: { provider?: EmailProvider; maxAttempts?: number; store?: boolean; disabled?: string[] } = {}) {
    const queue = new FakeQueue();
    const provider = options.provider ?? email();
    return { queue, provider, ...setup({ transports: { email: provider, sms: [] }, queue, store: options.store ?? true, disabled: options.disabled ?? [], ...(options.maxAttempts ? { maxAttempts: options.maxAttempts } : {}) }) };
  }

  it('returns as soon as the row and the job are there, also for a code, and calls no provider', async () => {
    const { service, queue, provider, outbox } = queued();
    const result = await service.send({ channel: 'email', to: 'ana@example.com', ...otp });
    expect(result).toMatchObject({ status: 'pending', provider: null });
    expect(provider.send).not.toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(outbox.rows[0]).toMatchObject({ status: 'pending', attempts: 0 });
    expect(jobAt(queue)).toMatchObject({ id: result.id, channel: 'email', attempt: 0, delayMs: 0 });
  });

  it('puts no content, address or code in the job: the content is encrypted and bound to the row', async () => {
    const { service, queue } = queued();
    const { id } = await service.send({ channel: 'email', to: 'ana@example.com', ...otp });
    const job = jobAt(queue);
    const stored = JSON.stringify({ id: job.id, at: job.at, p: job.p, sealed: job.sealed });
    expect(stored).not.toContain('123456');
    expect(stored).not.toContain('ana@example.com');
    expect(stored).not.toContain('Your verification code');
    expect(openContent(key, id, job.sealed!)?.email?.text).toContain('123456');
    expect(openContent(key, 'another-row', job.sealed!)).toBeNull();
    expect(openContent(sealKey('q'.repeat(40)), id, job.sealed!)).toBeNull();
    expect(openContent(key, id, `${job.sealed!.slice(0, -2)}AA`)).toBeNull();
  });

  it('ranks codes before security alerts before everything else', async () => {
    const { service, queue } = queued();
    await service.send({ channel: 'email', to: 'a@example.com', template: 'notification', data: { firstName: 'A', title: 'News', body: 'Hello' } });
    await service.send({ ...alert, to: 'a@example.com' });
    await service.send({ channel: 'email', to: 'a@example.com', ...otp });
    await service.send({ channel: 'email', to: 'a@example.com', template: 'notification', data: { firstName: 'A', title: 'Alert', body: 'Hello', notMeLink: 'https://x.example/forgot-password' } });
    expect(queue.jobs.map((job) => job.p)).toEqual([3, 2, 1, 2]);
  });

  it('keeps the row pending and leaves it to the retry loop when Redis is down, with one warning', async () => {
    const { service, queue, provider, outbox } = queued();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    queue.down = true;
    const results = [await service.send({ ...alert, to: 'a@example.com' }), await service.send({ ...alert, to: 'b@example.com' })];
    expect(results.map((r) => r.status)).toEqual(['pending', 'pending']);
    expect(warn.mock.calls.filter(([text]) => String(text).includes('Redis does not answer'))).toHaveLength(1);
    expect(outbox.rows.every((r) => r.status === 'pending' && r.nextAttemptAt <= new Date())).toBe(true);
    expect(await service.tick()).toBe(2);
    expect(provider.send).toHaveBeenCalledTimes(2);
    expect(outbox.rows.map((r) => r.status)).toEqual(['sent', 'sent']);
    queue.down = false;
    await service.send({ ...alert, to: 'c@example.com' });
    expect(queue.jobs).toHaveLength(1);
    warn.mockRestore();
  });

  it('the worker sends a queued message once and marks it sent', async () => {
    const { service, queue, provider, outbox } = queued();
    await service.send(alert);
    await service.processJob(jobAt(queue));
    expect(provider.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'ana@example.com' }));
    expect(outbox.rows[0]).toMatchObject({ status: 'sent', attempts: 1, nextAttemptAt: null });
  });

  it('does nothing for a job whose row was already sent, failed or removed', async () => {
    const { service, queue, provider, outbox } = queued();
    await service.send(alert);
    const job = jobAt(queue);
    await service.processJob(job);
    await service.processJob(job);
    expect(provider.send).toHaveBeenCalledTimes(1);
    outbox.rows[0]!.status = 'failed';
    await service.processJob(job);
    outbox.rows.length = 0;
    await service.processJob(job);
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it('lets only one of two workers send a message that both hold a job for', async () => {
    const { service, queue, provider } = queued();
    await service.send(alert);
    await Promise.all([service.processJob(jobAt(queue)), service.processJob(jobAt(queue))]);
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it('comes back later when another process is sending the row, and sends it when that process crashed', async () => {
    const { service, queue, provider, outbox } = queued();
    await service.send(alert);
    // Another worker claimed the row for a minute and died before it could send.
    outbox.rows[0]!.nextAttemptAt = new Date(Date.now() + 60_000);
    const later = await service.processJob(jobAt(queue));
    expect(provider.send).not.toHaveBeenCalled();
    expect(later).toBeGreaterThan(55_000);
    expect(later).toBeLessThanOrEqual(61_000);
    expect(await service.processJob(jobAt(queue), new Date(Date.now() + (later as number)))).toBeUndefined();
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(outbox.rows[0]).toMatchObject({ status: 'sent', lastError: null });
  });

  it('ignores the job of an earlier attempt', async () => {
    const { service, queue, provider, outbox } = queued();
    await service.send(alert);
    Object.assign(outbox.rows[0]!, { attempts: 1, nextAttemptAt: new Date(Date.now() - 1000) });
    expect(await service.processJob(jobAt(queue))).toBeUndefined();
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('keeps a message that waits longer than the grace time, behind a large broadcast or with no worker', async () => {
    const { service, queue, provider, outbox } = queued({ store: false });
    await service.send(alert);
    for (const minutes of [11, 22, 33]) expect(await service.tick(new Date(Date.now() + minutes * 60_000))).toBe(0);
    expect(outbox.rows[0]).toMatchObject({ status: 'pending', lastError: WAITING_IN_QUEUE });
    expect(provider.send).not.toHaveBeenCalled();
    await service.processJob(jobAt(queue), new Date(Date.now() + 34 * 60_000));
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(outbox.rows[0]).toMatchObject({ status: 'sent', lastError: null });
  });

  it('keeps a queued message while Redis is away, and sends it when Redis is back', async () => {
    const { service, queue, provider, outbox } = queued({ store: false });
    await service.send(alert);
    await service.send({ ...alert, to: 'b@example.com' });
    queue.down = true;
    await service.tick(new Date(Date.now() + 11 * 60_000));
    expect(queue.has).toHaveBeenCalledTimes(1);
    expect(outbox.rows.map((row) => row.status)).toEqual(['pending', 'pending']);
    queue.down = false;
    await service.processJob(jobAt(queue, 0), new Date(Date.now() + 12 * 60_000));
    await service.processJob(jobAt(queue, 1), new Date(Date.now() + 12 * 60_000));
    expect(provider.send).toHaveBeenCalledTimes(2);
  });

  it('fails a row only when its job is really gone', async () => {
    const { service, queue, outbox } = queued({ store: false });
    await service.send(alert);
    queue.jobs.length = 0;
    await service.tick(new Date(Date.now() + 11 * 60_000));
    expect(outbox.rows[0]).toMatchObject({ status: 'failed', lastError: 'content_not_retained' });
  });

  it('does not fail a retry that is due while its job is still in line', async () => {
    const provider = email();
    provider.send.mockRejectedValueOnce(new ProviderError('resend', 'busy', true));
    const { service, queue, outbox } = queued({ provider, store: false });
    await service.send(alert);
    await service.processJob(jobAt(queue));
    const due = new Date(Date.now() + backoffMs(1) + 1000);
    await service.tick(due);
    expect(outbox.rows[0]).toMatchObject({ status: 'pending', attempts: 1 });
    await service.processJob(jobAt(queue, 1), due);
    expect(outbox.rows[0]).toMatchObject({ status: 'sent', attempts: 2 });
    expect(provider.send).toHaveBeenCalledTimes(2);
  });

  it('holds a queued message while its channel is switched off', async () => {
    const disabled: string[] = [];
    const { service, queue, provider, outbox } = queued({ store: false, disabled });
    await service.send(alert);
    disabled.push('notifications.email');
    expect(await service.processJob(jobAt(queue))).toBeGreaterThan(0);
    expect(provider.send).not.toHaveBeenCalled();
    disabled.length = 0;
    await service.processJob(jobAt(queue), new Date(Date.now() + 10_000));
    expect(outbox.rows[0]).toMatchObject({ status: 'sent' });
  });

  it('does not let a second worker use a waiting row that is being sent', async () => {
    const provider = email();
    let release!: () => void;
    provider.send.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
    const { service, queue } = queued({ provider, store: false });
    await service.send(alert);
    await service.tick(new Date(Date.now() + 11 * 60_000));
    const first = service.processJob(jobAt(queue));
    await vi.waitFor(() => expect(provider.send).toHaveBeenCalledTimes(1));
    expect(await service.processJob(jobAt(queue))).toBeGreaterThan(0);
    release();
    await first;
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it('never sends a code that expired before it was delivered', async () => {
    const { service, queue, provider, outbox } = queued();
    await service.send({ channel: 'email', to: 'ana@example.com', ...otp });
    outbox.rows[0]!.createdAt = new Date(Date.now() - 6 * 60_000);
    await service.processJob(jobAt(queue));
    expect(provider.send).not.toHaveBeenCalled();
    expect(outbox.rows[0]).toMatchObject({ status: 'failed', lastError: 'expired', nextAttemptAt: null });
  });

  it('never sends an expired code from the retry loop either', async () => {
    const { service, provider, outbox } = queued();
    queuedDownRow(outbox);
    await service.tick();
    expect(provider.send).not.toHaveBeenCalled();
    expect(outbox.rows[0]).toMatchObject({ status: 'failed', lastError: 'expired' });
  });

  it('schedules the retry through the queue with the backoff of today, and gives up after the maximum', async () => {
    const provider = email(async () => {
      throw new ProviderError('resend', 'busy', true);
    });
    const { service, queue, outbox } = queued({ provider, maxAttempts: 2 });
    await service.send(alert);
    await service.processJob(jobAt(queue));
    expect(outbox.rows[0]).toMatchObject({ status: 'pending', attempts: 1 });
    expect(queue.jobs).toHaveLength(2);
    expect(queue.jobs[1]).toMatchObject({ attempt: 1, delayMs: backoffMs(1), p: 2 });
    expect(openContent(key, outbox.rows[0]!.id, queue.jobs[1]!.sealed!)?.email?.subject).toBeTruthy();
    await service.processJob(queue.jobs[1]!, new Date(Date.now() + 40_000));
    expect(outbox.rows[0]).toMatchObject({ status: 'failed', attempts: 2, nextAttemptAt: null });
    expect(queue.jobs).toHaveLength(2);
  });

  it('does not retry a code and does not queue a retry for a final error', async () => {
    const provider = email(async () => {
      throw new ProviderError('resend', 'invalid address', false);
    });
    const { service, queue, outbox } = queued({ provider });
    await service.send(alert);
    await service.processJob(jobAt(queue));
    expect(outbox.rows[0]).toMatchObject({ status: 'failed', attempts: 1 });
    expect(queue.jobs).toHaveLength(1);
  });

  it('fails a job whose content is neither sealed nor retained', async () => {
    const { service, queue, provider, outbox } = queued();
    await service.send(alert);
    const { sealed: _sealed, ...bare } = jobAt(queue);
    // A fresh service has no memory of the message: only the job could carry it.
    const other = setup({ transports: { email: provider, sms: [] }, queue: new FakeQueue(), store: false });
    other.outbox.rows.push({ ...outbox.rows[0]!, payload: null });
    await other.service.processJob(bare);
    expect(other.outbox.rows[0]).toMatchObject({ status: 'failed', lastError: 'content_not_retained' });
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('adds a whole broadcast in one call', async () => {
    const { service, queue, outbox } = queued();
    const inputs = Array.from({ length: 250 }, (_, index) => ({ channel: 'email' as const, to: `u${index}@example.com`, template: 'notification', data: { firstName: 'U', title: 'News', body: 'Hello' } }));
    const results = await service.sendMany(inputs);
    expect(results).toHaveLength(250);
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.jobs).toHaveLength(250);
    expect(outbox.insert).toHaveBeenCalledTimes(3);
    expect(outbox.rows).toHaveLength(250);
  });

  it('leaves a broadcast to the retry loop when Redis is down', async () => {
    const { service, queue, provider, outbox } = queued();
    queue.down = true;
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await service.sendMany([alert, { ...alert, to: 'b@example.com' }]);
    expect(await service.tick()).toBe(2);
    expect(provider.send).toHaveBeenCalledTimes(2);
    expect(outbox.rows.map((r) => r.status)).toEqual(['sent', 'sent']);
  });

  it('starts the worker, and closes the queue within the drain limit when the app stops', async () => {
    const { service, queue } = queued();
    service.onModuleInit();
    expect(queue.startWorker).toHaveBeenCalledTimes(1);
    await service.onModuleDestroy();
    expect(queue.close).toHaveBeenCalledWith(30_000);
  });
});

function queuedDownRow(outbox: FakeOutbox): void {
  outbox.rows.push({
    id: 'code',
    channel: 'email',
    template: 'otp',
    recipient: 'ana@example.com',
    payload: otp.data,
    status: 'pending',
    attempts: 0,
    nextAttemptAt: new Date(Date.now() - 1000),
    createdAt: new Date(Date.now() - 10 * 60_000),
  });
}

describe('code lifetime', () => {
  it('matches the lifetime of a one-time code', async () => {
    const { OTP_TTL_SECONDS } = await import('../auth/otp.service.js');
    expect(OTP_CODE_LIFETIME_MS).toBe(OTP_TTL_SECONDS * 1000);
  });
});
