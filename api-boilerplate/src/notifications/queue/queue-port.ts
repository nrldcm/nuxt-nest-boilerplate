import type { NotificationChannel } from '../entities/notification-outbox.entity.js';

/** Lower runs first (BullMQ rule). Codes and links a person waits for, then security alerts, then everything else. */
export type JobPriority = 1 | 2 | 3;
export type MessageKind = 'code' | 'alert' | 'normal';
export const PRIORITY_OF: Record<MessageKind, JobPriority> = { code: 1, alert: 2, normal: 3 };

const CODE_TEMPLATES = new Set(['otp', 'password-reset', 'verify-email']);
const ALERT_TEMPLATES = new Set(['new-device-login', 'mfa-changed', 'password-changed', 'recovery-decision']);

/** A broadcast notification that carries a "this was not me" link is a security alert. */
export function kindOf(template: string, data?: Record<string, unknown> | null): MessageKind {
  if (CODE_TEMPLATES.has(template)) return 'code';
  if (ALERT_TEMPLATES.has(template) || (template === 'notification' && typeof data?.notMeLink === 'string')) return 'alert';
  return 'normal';
}

/** What Redis holds for one job. The row id points to the outbox table; `sealed` is the encrypted content (see message-seal.ts). */
export interface JobData {
  id: string;
  /** The row's next_attempt_at, in whole seconds, when the job was made. Another time in the row means another process is sending it. */
  at: number;
  /** How many delivery attempts the row had when the job was made. A job of an earlier attempt does nothing. */
  attempt: number;
  /** Priority, kept so a retry keeps the rank of the first try. */
  p: JobPriority;
  sealed?: string;
}

export interface QueueJob extends JobData {
  channel: NotificationChannel;
  delayMs: number;
}

export interface QueueState {
  /** The producer is connected to Redis. */
  up: boolean;
  /** This process runs a worker. */
  worker: boolean;
  waiting: number;
  active: number;
  delayed: number;
  /** Jobs BullMQ gave up on; they are removed, and the outbox row stays for the retry loop. */
  failed: number;
}

/** Resolves with a number of milliseconds when the job has to come back later, and with nothing when it is settled. */
export type JobHandler = (data: JobData) => Promise<number | void>;

/** The part of the queue the notification service needs. The BullMQ implementation is in bull-queue.ts. */
export interface NotificationQueue {
  /** Adds jobs, failing fast when Redis does not answer. */
  add(jobs: QueueJob[]): Promise<void>;
  startWorker(handler: JobHandler): Promise<void>;
  /** Whether the job of this delivery attempt is still in Redis. Rejects when Redis does not answer. */
  has(channel: NotificationChannel, id: string, attempt: number): Promise<boolean>;
  /** Never throws: counts are zero when Redis is down. */
  state(): Promise<QueueState>;
  /** Stops taking jobs and waits for the running ones, at most `drainMs`. */
  close(drainMs: number): Promise<void>;
}

export const NOTIFICATION_QUEUE = Symbol('NOTIFICATION_QUEUE');

/** BullMQ job ids cannot hold ":" and must be unique per delivery attempt of a row. */
export const jobIdOf = (id: string, attempt: number): string => `m-${id}-${attempt}`;
export const atOf = (date: Date): number => Math.floor(date.getTime() / 1000);
