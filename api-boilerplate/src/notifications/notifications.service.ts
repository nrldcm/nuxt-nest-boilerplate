import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { In, LessThan, LessThanOrEqual, MoreThan, type DataSource, type Repository } from 'typeorm';
import type { Env } from '../config/env.js';
import { exactDate, newId } from '../database/columns.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { NotificationOutboxEntity, type NotificationChannel } from './entities/notification-outbox.entity.js';
import { isPhilippineNumber, isSmsAllowed } from './phone.js';
import {
  OutboxEmailProvider,
  OutboxSmsProvider,
  ProviderError,
  ResendEmailProvider,
  SemaphoreSmsProvider,
  SendGridEmailProvider,
  TwilioSmsProvider,
  type EmailProvider,
  type SmsProvider,
} from './providers.js';
import { brandNameFrom, DEFAULT_BRAND, type EmailBrand } from './email-layout.js';
import { openContent, sealContent, sealKey, type MessageContent } from './queue/message-seal.js';
import { atOf, kindOf, NOTIFICATION_QUEUE, PRIORITY_OF, type JobData, type JobPriority, type NotificationQueue, type QueueJob } from './queue/queue-port.js';
import { renderTemplate, type RenderedMessage } from './templates.js';

export interface SendInput {
  channel: NotificationChannel;
  to: string;
  template: string;
  data: Record<string, unknown>;
  userId?: string | undefined;
}

export interface SendOptions {
  /** Deliver in this call and report the result. Without a queue this is the default for OTP sends and for outbox-only providers. */
  wait?: boolean;
}

export interface SendResult {
  id: string;
  status: 'sent' | 'pending' | 'failed';
  provider: string | null;
  error?: string | undefined;
}

export interface Transports {
  email: EmailProvider;
  sms: SmsProvider[];
}

export const NOTIFICATION_TRANSPORTS = Symbol('NOTIFICATION_TRANSPORTS');

export function buildTransports(env: Env, fetchFn: typeof fetch = fetch): Transports {
  const email: EmailProvider =
    env.EMAIL_PROVIDER === 'resend'
      ? new ResendEmailProvider(env.RESEND_API_KEY!, env.EMAIL_FROM, fetchFn)
      : env.EMAIL_PROVIDER === 'sendgrid'
        ? new SendGridEmailProvider(env.SENDGRID_API_KEY!, env.EMAIL_FROM, fetchFn)
        : new OutboxEmailProvider();
  const sms = env.SMS_PROVIDERS.map((name): SmsProvider => {
    if (name === 'semaphore') return new SemaphoreSmsProvider(env.SEMAPHORE_API_KEY!, env.SEMAPHORE_SENDER_NAME, fetchFn);
    if (name === 'twilio') return new TwilioSmsProvider(env.TWILIO_ACCOUNT_SID!, env.TWILIO_AUTH_TOKEN!, env.TWILIO_FROM!, fetchFn);
    return new OutboxSmsProvider();
  });
  return { email, sms };
}

/** `+63` numbers try Semaphore first, other countries Twilio; the rest follow in the configured order. */
export function routeSms(providers: readonly SmsProvider[], to: string): SmsProvider[] {
  const preferred = isPhilippineNumber(to) ? 'semaphore' : 'twilio';
  const first = providers.filter((p) => p.name === preferred);
  return [...first, ...providers.filter((p) => p.name !== preferred)];
}

const LEASE_MS = 60_000;
/** How long the retry loop leaves a row alone while its job waits in Redis. Codes use the short lease. */
const QUEUE_GRACE_MS = 600_000;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 3_600_000;
const MEMORY_LIMIT = 5000;
const OUTBOX_RETENTION_MS = 30 * 24 * 3600 * 1000;
const PURGE_INTERVAL_MS = 3600_000;
const STATS_INTERVAL_MS = 15_000;
const INSERT_CHUNK = 100;
const NO_RETRY_TEMPLATES = new Set(['otp']);
/** A code that is still undelivered after this long is never sent: the person has asked for a new one. Keep in step with OTP_TTL_SECONDS. */
export const OTP_CODE_LIFETIME_MS = 300_000;
const MAX_AGE_MS: Record<string, number> = { otp: OTP_CODE_LIFETIME_MS };

/** In `last_error` of a pending row: nothing went wrong, its job (with the content) is still in Redis and the row waits for it. */
export const WAITING_IN_QUEUE = 'waiting_in_queue';
/** After this long without an answer from Redis the job of a row is taken as lost. */
const QUEUE_LOST_AFTER_MS = 24 * 3600_000;

type Content = MessageContent;

interface Prepared {
  row: Partial<NotificationOutboxEntity>;
  id: string;
  content: Content;
  isOtp: boolean;
  priority: JobPriority;
  refusal: string | null;
}

export const backoffMs = (attempts: number): number => Math.min(BACKOFF_BASE_MS * 2 ** Math.max(attempts - 1, 0), BACKOFF_MAX_MS);

@Injectable()
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly content = new Map<string, Content>();
  private timer?: NodeJS.Timeout;
  private statsTimer?: NodeJS.Timeout;
  private lastPurge = 0;
  private queueWarned = false;
  private readonly storeContent: boolean;
  private readonly allowedCountries: string[];
  private readonly retryIntervalMs: number;
  private readonly maxAttempts: number;
  private readonly production: boolean;
  private readonly brand: EmailBrand;
  private readonly runWorker: boolean;
  private readonly drainMs: number;
  private readonly key: Buffer | null;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly settings: SettingsService,
    config: ConfigService<Env, true>,
    @Inject(NOTIFICATION_TRANSPORTS) private readonly transports: Transports,
    @Optional() @Inject(NOTIFICATION_QUEUE) private readonly queue: NotificationQueue | null = null,
    @Optional() @Inject(MetricsService) private readonly metrics: MetricsService | null = null,
  ) {
    this.storeContent = config.get('NOTIFICATIONS_STORE_CONTENT', { infer: true });
    this.allowedCountries = config.get('SMS_ALLOWED_COUNTRIES', { infer: true });
    this.retryIntervalMs = config.get('NOTIFICATIONS_RETRY_INTERVAL_MS', { infer: true });
    this.maxAttempts = config.get('NOTIFICATIONS_MAX_ATTEMPTS', { infer: true });
    this.production = config.get('NODE_ENV', { infer: true }) === 'production';
    this.runWorker = config.get('NOTIFICATIONS_WORKER', { infer: true }) ?? true;
    this.drainMs = config.get('SYSTEM_DRAIN_TIMEOUT_MS', { infer: true }) ?? 30_000;
    this.key = queue ? sealKey(config.get('OTP_PEPPER', { infer: true })) : null;
    this.brand = {
      name: config.get('EMAIL_BRAND_NAME', { infer: true }) ?? brandNameFrom(config.get('EMAIL_FROM', { infer: true }) ?? ''),
      color: config.get('EMAIL_BRAND_COLOR', { infer: true }) ?? DEFAULT_BRAND.color,
      logoUrl: config.get('EMAIL_LOGO_URL', { infer: true }),
      timeZone: config.get('SCHEDULE_DEFAULT_TIMEZONE', { infer: true }) ?? DEFAULT_BRAND.timeZone,
    };
  }

  private get outbox(): Repository<NotificationOutboxEntity> {
    return this.dataSource.getRepository(NotificationOutboxEntity);
  }

  onModuleInit(): void {
    if (this.production && (this.transports.email.name === 'outbox' || this.transports.sms.every((p) => p.name === 'outbox'))) {
      this.logger.warn('A notification channel uses the outbox provider in production: messages are stored but never delivered');
    }
    if (this.queue) {
      if (this.runWorker) {
        this.queue.startWorker((data) => this.processJob(data)).catch(() => this.logger.warn('The notification worker could not start; the retry loop still delivers'));
      }
      if (this.metrics) {
        void this.refreshStats();
        this.statsTimer = setInterval(() => void this.refreshStats(), STATS_INTERVAL_MS);
        this.statsTimer.unref();
      }
    }
    if (this.retryIntervalMs <= 0) return;
    this.timer = setInterval(() => void this.tick().catch((error) => this.logger.error('Retry loop failed', error instanceof Error ? error.stack : error)), this.retryIntervalMs);
    this.timer.unref();
  }

  /** Stops the loop, then lets the running jobs finish within the drain limit before the database closes. */
  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.statsTimer) clearInterval(this.statsTimer);
    await this.queue?.close(this.drainMs).catch(() => undefined);
  }

  smsAllowed(phone: string): boolean {
    return isSmsAllowed(phone, this.allowedCountries);
  }

  async send(input: SendInput, options: SendOptions = {}): Promise<SendResult> {
    const prepared = await this.prepare(input);
    const { row, id, content, isOtp } = prepared;
    const now = row.createdAt!;
    const queued = this.queue !== null && options.wait !== true;
    if (queued && !prepared.refusal) row.nextAttemptAt = new Date(now.getTime() + (isOtp ? LEASE_MS : QUEUE_GRACE_MS));
    await this.outbox.insert(row as never);
    if (prepared.refusal) return { id, status: 'failed', provider: null, error: prepared.refusal };

    const channelOn = await this.channelEnabled(input.channel);
    if (!channelOn) {
      this.remember(id, content);
      await this.outbox.update({ id }, { nextAttemptAt: new Date(now.getTime() + this.pollDelay()) });
      return { id, status: 'pending', provider: null };
    }
    if (queued) {
      if (!(await this.enqueue([this.jobFor(prepared, 0, 0)]))) await this.handBackToLoop([id], [[id, content]]);
      return { id, status: 'pending', provider: null };
    }

    this.remember(id, content);
    const outboxOnly = input.channel === 'email' ? this.transports.email.name === 'outbox' : this.transports.sms.every((p) => p.name === 'outbox');
    const wait = options.wait ?? (isOtp || outboxOnly);
    const attempt = this.deliver(row as NotificationOutboxEntity, content);
    if (wait) return attempt;
    attempt.catch((error) => this.logger.error(`Delivery of ${id} failed unexpectedly`, error instanceof Error ? error.stack : error));
    return { id, status: 'pending', provider: null };
  }

  /**
   * Many messages at once, for broadcasts: rows are written in chunks and the jobs are added in one call.
   * Without a queue it is the same as calling send() one by one.
   */
  async sendMany(inputs: SendInput[]): Promise<SendResult[]> {
    if (!this.queue) {
      const results: SendResult[] = [];
      for (const input of inputs) {
        try {
          results.push(await this.send(input));
        } catch (error) {
          // One message that cannot be written must not stop the others.
          this.logger.error('Could not write a notification row', error instanceof Error ? error.stack : error);
          results.push({ id: '', status: 'failed', provider: null, error: 'not_stored' });
        }
      }
      return results;
    }
    const prepared: Prepared[] = [];
    for (const input of inputs) prepared.push(await this.prepare(input));
    const enabled = new Map<NotificationChannel, boolean>();
    for (const channel of new Set(inputs.map((i) => i.channel))) enabled.set(channel, await this.channelEnabled(channel));
    const ready: Prepared[] = [];
    const results: SendResult[] = [];
    for (const [index, item] of prepared.entries()) {
      const channel = inputs[index]!.channel;
      if (item.refusal) results.push({ id: item.id, status: 'failed', provider: null, error: item.refusal });
      else {
        const on = enabled.get(channel)!;
        item.row.nextAttemptAt = new Date(item.row.createdAt!.getTime() + (on ? (item.isOtp ? LEASE_MS : QUEUE_GRACE_MS) : this.pollDelay()));
        if (on) ready.push(item);
        else this.remember(item.id, item.content);
        results.push({ id: item.id, status: 'pending', provider: null });
      }
    }
    for (let from = 0; from < prepared.length; from += INSERT_CHUNK) {
      await this.outbox.insert(prepared.slice(from, from + INSERT_CHUNK).map((item) => item.row) as never);
    }
    if (ready.length > 0 && !(await this.enqueue(ready.map((item) => this.jobFor(item, 0, 0))))) {
      await this.handBackToLoop(
        ready.map((item) => item.id),
        ready.map((item): [string, Content] => [item.id, item.content]),
      );
    }
    return results;
  }

  /** Processes due retries once. The interval loop calls it; tests may call it directly. */
  async tick(now = new Date()): Promise<number> {
    const due = await this.outbox.find({
      where: { status: 'pending', nextAttemptAt: LessThanOrEqual(now) },
      order: { nextAttemptAt: 'ASC' },
      take: 20,
    });
    let processed = 0;
    let redisAnswers = true;
    for (const row of due) {
      const content = this.content.get(row.id) ?? this.rehydrate(row);
      if (!content && this.queue && !this.expired(row, now)) {
        // Only Redis has the content. A row can be due while its job still waits: behind a large broadcast, or with no worker running.
        const job = redisAnswers ? await this.queue.has(row.channel, row.id, row.attempts).catch(() => null) : null;
        if (job === null) redisAnswers = false;
        if (job || (job === null && now.getTime() - new Date(row.createdAt).getTime() < QUEUE_LOST_AFTER_MS)) {
          await this.waitForJob(row, now);
          continue;
        }
      }
      if (!(await this.claim(row, now))) continue;
      processed += 1;
      if (await this.expire(row, now)) continue;
      if (!(await this.channelEnabled(row.channel))) {
        await this.outbox.update({ id: row.id }, { nextAttemptAt: new Date(now.getTime() + this.pollDelay()) });
        continue;
      }
      if (!content) {
        await this.outbox.update({ id: row.id }, { status: 'failed', lastError: 'content_not_retained', nextAttemptAt: null });
        continue;
      }
      await this.deliver(row, content);
    }
    if (now.getTime() - this.lastPurge >= PURGE_INTERVAL_MS) {
      this.lastPurge = now.getTime();
      await this.outbox.delete({ createdAt: LessThan(new Date(now.getTime() - OUTBOX_RETENTION_MS)), status: 'sent' });
      await this.outbox.delete({ createdAt: LessThan(new Date(now.getTime() - OUTBOX_RETENTION_MS)), status: 'failed' });
    }
    return processed;
  }

  /**
   * What the worker does with one job. The outbox row decides: a row that is no longer pending (sent, failed, purged) or that
   * has had a later attempt is left alone, so a repeated, late or stray job can never send a message twice.
   * A row that another process is sending right now makes the job come back when that process must be done: if it crashed, the
   * job is the only place that still has the content. Returns after how many milliseconds to come back, or nothing when settled.
   */
  async processJob(data: JobData, now = new Date()): Promise<number | void> {
    const row = await this.outbox.findOneBy({ id: data.id });
    if (!row || row.status !== 'pending' || !row.nextAttemptAt || row.attempts !== data.attempt) return;
    const scheduled = row.nextAttemptAt;
    const beingSent = scheduled > now && atOf(scheduled) !== data.at && row.lastError !== WAITING_IN_QUEUE;
    if (beingSent) return Math.min(scheduled.getTime() - now.getTime(), LEASE_MS) + 1_000;
    if (!(await this.claim(row, now))) return 1_000;
    if (await this.expire(row, now)) return;
    if (!(await this.channelEnabled(row.channel))) {
      await this.outbox.update({ id: row.id }, { nextAttemptAt: new Date(now.getTime() + QUEUE_GRACE_MS), lastError: WAITING_IN_QUEUE });
      return this.pollDelay();
    }
    const content = (data.sealed && this.key ? openContent(this.key, row.id, data.sealed) : null) ?? this.content.get(row.id) ?? this.rehydrate(row);
    if (!content) {
      await this.outbox.update({ id: row.id }, { status: 'failed', lastError: 'content_not_retained', nextAttemptAt: null });
      return;
    }
    await this.deliver(row, content, data.p);
  }

  async list(filter: { channel?: NotificationChannel | undefined; recipient?: string | undefined; limit: number }) {
    const query = this.outbox.createQueryBuilder('o').orderBy('o.createdAt', 'DESC').take(filter.limit);
    if (filter.channel) query.andWhere('o.channel = :channel', { channel: filter.channel });
    if (filter.recipient) query.andWhere('o.recipient = :recipient', { recipient: filter.recipient });
    return query.getMany();
  }

  private pollDelay(): number {
    return Math.max(this.retryIntervalMs, 5_000);
  }

  private async prepare(input: SendInput): Promise<Prepared> {
    const rendered = renderTemplate(input.template, input.data, this.brand);
    const id = newId();
    const now = new Date();
    const isOtp = NO_RETRY_TEMPLATES.has(input.template);
    const content: Content =
      input.channel === 'email'
        ? { email: { subject: rendered.subject, text: rendered.text, html: rendered.html } }
        : { sms: rendered.sms ?? rendered.text.slice(0, 300) };
    const refusal = await this.refusal(input, isOtp);
    const row: Partial<NotificationOutboxEntity> = {
      id,
      channel: input.channel,
      template: input.template,
      recipient: input.to,
      userId: input.userId ?? null,
      subject: input.channel === 'email' ? rendered.subject.slice(0, 255) : null,
      body: this.storeContent ? (content.email?.text ?? content.sms ?? null) : null,
      payload: this.storeContent ? input.data : null,
      status: refusal ? 'failed' : 'pending',
      provider: null,
      attempts: 0,
      lastError: refusal ?? null,
      nextAttemptAt: refusal ? null : new Date(now.getTime() + LEASE_MS),
      createdAt: now,
      sentAt: null,
    };
    return { row, id, content, isOtp, refusal, priority: PRIORITY_OF[kindOf(input.template, input.data)] };
  }

  private async refusal(input: SendInput, isOtp: boolean): Promise<string | null> {
    if (input.channel === 'sms' && !isSmsAllowed(input.to, this.allowedCountries)) return 'country_not_allowed';
    if (isOtp && !(await this.channelEnabled(input.channel))) return 'feature_disabled';
    return null;
  }

  private async channelEnabled(channel: NotificationChannel): Promise<boolean> {
    return (await this.settings.featureState(`notifications.${channel}`)).enabled;
  }

  private jobFor(item: Pick<Prepared, 'id' | 'row' | 'content' | 'priority'>, attempt: number, delayMs: number): QueueJob {
    return {
      id: item.id,
      channel: item.row.channel!,
      at: atOf(item.row.nextAttemptAt!),
      p: item.priority,
      attempt,
      delayMs,
      sealed: sealContent(this.key!, item.id, item.content),
    };
  }

  /** Adds jobs; returns false, with one warning until Redis is back, when it does not answer. The rows stay pending either way. */
  private async enqueue(jobs: QueueJob[]): Promise<boolean> {
    if (!this.queue) return false;
    try {
      await this.queue.add(jobs);
      if (this.queueWarned) {
        this.queueWarned = false;
        this.logger.log('Redis answers again: messages go through the queue');
      }
      return true;
    } catch {
      if (!this.queueWarned) {
        this.queueWarned = true;
        this.logger.warn('Redis does not answer: messages stay in the outbox and the retry loop sends them. Logged once until Redis is back');
      }
      return false;
    }
  }

  /** Makes rows due now, so the retry loop sends them, and keeps their content in memory for it. */
  private async handBackToLoop(ids: string[], contents: [string, Content][]): Promise<void> {
    for (const [id, content] of contents) this.remember(id, content);
    for (let from = 0; from < ids.length; from += INSERT_CHUNK) {
      await this.outbox.update({ id: In(ids.slice(from, from + INSERT_CHUNK)) }, { nextAttemptAt: new Date() });
    }
  }

  /** Takes the row for this process for one minute. Only one process wins, however many hold the same snapshot. */
  private async claim(row: NotificationOutboxEntity, now: Date): Promise<boolean> {
    const claimed = await this.outbox
      .createQueryBuilder()
      .update()
      .set({ nextAttemptAt: new Date(now.getTime() + LEASE_MS), ...(row.lastError === WAITING_IN_QUEUE ? { lastError: null } : {}) })
      .where('id = :id', { id: row.id })
      .andWhere('status = :status', { status: 'pending' })
      .andWhere('next_attempt_at = :at', { at: exactDate(row.nextAttemptAt!) })
      .updateEntity(false)
      .execute();
    return claimed.affected === 1;
  }

  /** Moves a due row forward because its job will send it. Does nothing when a worker claims the row at the same moment. */
  private async waitForJob(row: NotificationOutboxEntity, now: Date): Promise<void> {
    const again = NO_RETRY_TEMPLATES.has(row.template) ? LEASE_MS : QUEUE_GRACE_MS;
    await this.outbox
      .createQueryBuilder()
      .update()
      .set({ nextAttemptAt: new Date(now.getTime() + again), lastError: WAITING_IN_QUEUE })
      .where('id = :id', { id: row.id })
      .andWhere('status = :status', { status: 'pending' })
      .andWhere('next_attempt_at = :at', { at: exactDate(row.nextAttemptAt!) })
      .updateEntity(false)
      .execute();
  }

  private expired(row: NotificationOutboxEntity, now: Date): boolean {
    const maxAge = MAX_AGE_MS[row.template];
    return maxAge !== undefined && now.getTime() - new Date(row.createdAt).getTime() > maxAge;
  }

  /** After a claim: an expired code ends here without calling a provider. */
  private async expire(row: NotificationOutboxEntity, now: Date): Promise<boolean> {
    if (!this.expired(row, now)) return false;
    await this.outbox.update({ id: row.id }, { status: 'failed', lastError: 'expired', nextAttemptAt: null });
    this.content.delete(row.id);
    return true;
  }

  private remember(id: string, content: Content): void {
    if (this.content.size >= MEMORY_LIMIT) this.content.delete(this.content.keys().next().value!);
    this.content.set(id, content);
  }

  private rehydrate(row: NotificationOutboxEntity): Content | null {
    if (!row.payload) return null;
    try {
      const rendered: RenderedMessage = renderTemplate(row.template, row.payload, this.brand);
      return row.channel === 'email'
        ? { email: { subject: rendered.subject, text: rendered.text, html: rendered.html } }
        : { sms: rendered.sms ?? rendered.text.slice(0, 300) };
    } catch {
      return null;
    }
  }

  private async deliver(row: NotificationOutboxEntity, content: Content, priority?: JobPriority): Promise<SendResult> {
    const attempts = row.attempts + 1;
    const errors: ProviderError[] = [];
    let provider: string | null = null;
    try {
      if (row.channel === 'email') {
        provider = this.transports.email.name;
        await this.transports.email.send({ id: row.id, to: row.recipient, ...content.email! });
      } else {
        provider = null;
        for (const candidate of routeSms(this.transports.sms, row.recipient)) {
          try {
            await candidate.send({ id: row.id, to: row.recipient, text: content.sms! });
            provider = candidate.name;
            errors.length = 0;
            break;
          } catch (error) {
            errors.push(error instanceof ProviderError ? error : new ProviderError(candidate.name, 'unexpected provider error', true));
          }
        }
        if (errors.length > 0) throw errors.at(-1);
      }
    } catch (error) {
      const failure = error instanceof ProviderError ? error : new ProviderError(provider ?? 'unknown', 'unexpected provider error', true);
      const retryable = errors.length > 0 ? errors.some((e) => e.retryable) : failure.retryable;
      const final = !retryable || attempts >= this.maxAttempts || NO_RETRY_TEMPLATES.has(row.template);
      const message = (errors.length > 0 ? errors.map((e) => e.message).join(' | ') : failure.message).slice(0, 500);
      const delay = backoffMs(attempts);
      const nextAttemptAt = final ? null : new Date(Date.now() + delay);
      await this.outbox.update(
        { id: row.id },
        { attempts, provider: failure.provider, status: final ? 'failed' : 'pending', lastError: message, nextAttemptAt },
      );
      if (final) this.content.delete(row.id);
      else if (this.queue && nextAttemptAt) {
        // The queue is the retry clock; if Redis does not answer, the row is already due at nextAttemptAt for the loop.
        const retry = this.jobFor({ id: row.id, row: { ...row, nextAttemptAt }, content, priority: priority ?? PRIORITY_OF[kindOf(row.template)] }, attempts, delay);
        if (!(await this.enqueue([retry]))) this.remember(row.id, content);
      }
      this.logger.warn(`${row.channel} ${row.template} ${row.id} ${final ? 'failed' : 'will retry'} (${failure.provider})`);
      return { id: row.id, status: final ? 'failed' : 'pending', provider: failure.provider, error: message };
    }
    await this.outbox.update({ id: row.id }, { attempts, provider, status: 'sent', sentAt: new Date(), lastError: null, nextAttemptAt: null });
    this.content.delete(row.id);
    return { id: row.id, status: 'sent', provider };
  }

  /** Numbers for the metrics: the queue's counts, rows that failed in the last day and how long the oldest pending row has waited. */
  private async refreshStats(): Promise<void> {
    try {
      const state = await this.queue!.state();
      const oldest = await this.outbox.createQueryBuilder('o').select('MIN(o.createdAt)', 'oldest').where('o.status = :status', { status: 'pending' }).getRawOne<{ oldest: Date | string | null }>();
      const failedRows = await this.outbox.countBy({ status: 'failed', createdAt: MoreThan(new Date(Date.now() - 24 * 3600_000)) });
      this.metrics?.setNotificationQueue({
        waiting: state.waiting,
        active: state.active,
        delayed: state.delayed,
        failed: state.failed + failedRows,
        oldestWaitingSeconds: oldest?.oldest ? Math.max(0, (Date.now() - new Date(oldest.oldest).getTime()) / 1000) : 0,
      });
    } catch {
      this.metrics?.setNotificationQueue(null);
    }
  }
}
