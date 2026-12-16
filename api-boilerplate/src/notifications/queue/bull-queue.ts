import { Logger } from '@nestjs/common';
import { DelayedError, Queue, Worker } from 'bullmq';
import type { NotificationChannel } from '../entities/notification-outbox.entity.js';
import { jobIdOf, type JobData, type JobHandler, type NotificationQueue, type QueueJob, type QueueState } from './queue-port.js';

export interface BullQueueSettings {
  url: string;
  prefix: string;
  concurrency: number;
  perSecond: Record<NotificationChannel, number>;
}

const CHANNELS: NotificationChannel[] = ['email', 'sms'];
/** How long a request may wait for Redis before the message is left to the retry loop. */
const ADD_TIMEOUT_MS = 2_000;
const STATE_TIMEOUT_MS = 2_000;
const JOB_NAME = 'deliver';
/** A job that cannot be settled (the database is away) is tried again for an hour. It never calls the provider in that time. */
const SETTLE_RETRY_MS = 10_000;
const SETTLE_ATTEMPTS = 360;
/** How often a job may lose its worker (a crash) before BullMQ gives it up. */
const MAX_CRASHES = 10;

interface RedisClient {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  quit(): Promise<unknown>;
  disconnect(): void;
}
type RedisConstructor = new (url: string, options: Record<string, unknown>) => RedisClient;

/** ioredis is the Redis driver BullMQ 6 uses; it is loaded here so the app also starts, without a queue, when it is missing. */
async function loadRedis(): Promise<RedisConstructor> {
  const name = 'ioredis';
  const loaded = (await import(name)) as { default?: RedisConstructor } & Partial<RedisConstructor>;
  return (loaded.default ?? loaded) as RedisConstructor;
}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    work.then(
      (value) => (clearTimeout(timer), resolve(value)),
      (error) => (clearTimeout(timer), reject(error)),
    );
  });
}

/**
 * The messages in flight, in Redis. One queue per channel, so an email flood never slows a text code and each channel has its own rate.
 * Jobs hold only the row id, the schedule and the sealed content. They are removed when done and when they fail for good.
 */
export class BullQueue implements NotificationQueue {
  private readonly logger = new Logger('NotificationQueue');
  private readonly queues = new Map<NotificationChannel, Queue<JobData, void, string>>();
  private readonly workers: Worker<JobData, void, string>[] = [];
  private workerRedis?: RedisClient;

  private constructor(
    private readonly settings: BullQueueSettings,
    private readonly Redis: RedisConstructor,
    private readonly producerRedis: RedisClient,
  ) {
    // Without a listener ioredis prints every connection error. The service warns once when a message cannot be queued.
    producerRedis.on('error', () => undefined);
    for (const channel of CHANNELS) {
      this.queues.set(channel, new Queue<JobData, void, string>(channel, { connection: producerRedis as never, prefix: settings.prefix }));
      this.queues.get(channel)!.on('error', () => undefined);
    }
  }

  static async create(settings: BullQueueSettings): Promise<BullQueue> {
    const Redis = await loadRedis();
    // A request must not wait for Redis: with the offline queue off a command fails at once while the connection is down.
    const producer = new Redis(settings.url, {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
      retryStrategy: (times: number) => Math.min(times * 250, 3_000),
    });
    return new BullQueue(settings, Redis, producer);
  }

  async add(jobs: QueueJob[]): Promise<void> {
    for (const channel of CHANNELS) {
      const mine = jobs.filter((job) => job.channel === channel);
      if (mine.length === 0) continue;
      const queue = this.queues.get(channel)!;
      await within(queue.waitUntilReady(), ADD_TIMEOUT_MS);
      await within(
        queue.addBulk(
          mine.map((job) => ({
            name: JOB_NAME,
            data: { id: job.id, at: job.at, attempt: job.attempt, p: job.p, ...(job.sealed ? { sealed: job.sealed } : {}) },
            opts: {
              jobId: jobIdOf(job.id, job.attempt),
              priority: job.p,
              delay: job.delayMs,
              // A job is only the hand-over: the row is the record. Nothing stays in Redis once the job is done or has failed.
              removeOnComplete: true,
              removeOnFail: true,
              stackTraceLimit: 0,
              attempts: SETTLE_ATTEMPTS,
              backoff: { type: 'fixed', delay: SETTLE_RETRY_MS },
            },
          })),
        ),
        ADD_TIMEOUT_MS * 2,
      );
    }
  }

  async startWorker(handler: JobHandler): Promise<void> {
    if (this.workers.length > 0) return;
    // A worker holds a blocking connection, which must retry for ever.
    const redis = new this.Redis(this.settings.url, { maxRetriesPerRequest: null, retryStrategy: (times: number) => Math.min(times * 250, 3_000) });
    redis.on('error', () => undefined);
    this.workerRedis = redis;
    for (const channel of CHANNELS) {
      const worker = new Worker<JobData, void, string>(
        channel,
        async (job, token) => {
          let later: number | void;
          try {
            later = await handler(job.data);
          } catch (error) {
            // The queue keeps this text, so it names no recipient, code or provider answer. The row stays pending for a retry.
            this.logger.warn(`A ${channel} job ${job.data.id} failed before it could be settled (${error instanceof Error ? error.name : 'error'})`);
            throw new Error('delivery_job_failed');
          }
          if (later === undefined) return;
          await job.moveToDelayed(Date.now() + later, token);
          throw new DelayedError();
        },
        {
          connection: redis as never,
          prefix: this.settings.prefix,
          concurrency: this.settings.concurrency,
          maxStalledCount: MAX_CRASHES,
          limiter: { max: this.settings.perSecond[channel], duration: 1_000 },
        },
      );
      worker.on('error', () => undefined);
      this.workers.push(worker);
    }
  }

  async has(channel: NotificationChannel, id: string, attempt: number): Promise<boolean> {
    return (await within(this.queues.get(channel)!.getJob(jobIdOf(id, attempt)), STATE_TIMEOUT_MS)) !== undefined;
  }

  async state(): Promise<QueueState> {
    const state: QueueState = { up: false, worker: this.workers.length > 0, waiting: 0, active: 0, delayed: 0, failed: 0 };
    try {
      for (const queue of this.queues.values()) {
        const counts = await within(queue.getJobCounts('waiting', 'prioritized', 'active', 'delayed', 'failed'), STATE_TIMEOUT_MS);
        state.waiting += (counts.waiting ?? 0) + (counts.prioritized ?? 0);
        state.active += counts.active ?? 0;
        state.delayed += counts.delayed ?? 0;
        state.failed += counts.failed ?? 0;
      }
      state.up = true;
    } catch {
      state.up = false;
    }
    return state;
  }

  async close(drainMs: number): Promise<void> {
    // Stop taking jobs and wait for the running ones; past the limit the connection is cut and BullMQ gives the job to another worker.
    await Promise.all(
      this.workers.map(async (worker) => {
        try {
          await within(worker.close(), drainMs);
        } catch {
          await worker.close(true).catch(() => undefined);
        }
      }),
    );
    await Promise.all([...this.queues.values()].map((queue) => queue.close().catch(() => undefined)));
    for (const client of [this.workerRedis, this.producerRedis]) {
      if (!client) continue;
      await within(client.quit(), 1_000).catch(() => client.disconnect());
    }
  }
}

/** The queue for this environment, or null when REDIS_URL is empty (or the Redis driver is not installed): then everything works as without Redis. */
export async function createNotificationQueue(config: {
  REDIS_URL: string;
  REDIS_KEY_PREFIX: string;
  NOTIFICATIONS_CONCURRENCY: number;
  NOTIFICATIONS_EMAIL_PER_SECOND: number;
  NOTIFICATIONS_SMS_PER_SECOND: number;
}): Promise<NotificationQueue | null> {
  if (!config.REDIS_URL) return null;
  try {
    return await BullQueue.create({
      url: config.REDIS_URL,
      prefix: config.REDIS_KEY_PREFIX,
      concurrency: config.NOTIFICATIONS_CONCURRENCY,
      perSecond: { email: config.NOTIFICATIONS_EMAIL_PER_SECOND, sms: config.NOTIFICATIONS_SMS_PER_SECOND },
    });
  } catch {
    new Logger('NotificationQueue').error('REDIS_URL is set but the "ioredis" package cannot be loaded (npm install ioredis). Messages are sent without the queue.');
    return null;
  }
}
