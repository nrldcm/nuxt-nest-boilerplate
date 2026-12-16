import { z } from 'zod';

const bool = (fallback: boolean) => z.stringbool().default(fallback);
const rate = (fallback: number) => z.coerce.number().int().min(1).max(1000).default(fallback);

/** Settings of the Redis queue that hands emails and texts to a worker. Empty REDIS_URL means no queue. */
export const queueEnvShape = {
  REDIS_URL: z.string().trim().default(''),
  REDIS_KEY_PREFIX: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, 'letters, digits, - and _ only').default('boilerplate'),
  REDIS_ALLOW_INSECURE: bool(false),
  NOTIFICATIONS_WORKER: bool(true),
  NOTIFICATIONS_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
  NOTIFICATIONS_EMAIL_PER_SECOND: rate(10),
  NOTIFICATIONS_SMS_PER_SECOND: rate(5),
};

export interface RedisAddress {
  host: string;
  tls: boolean;
  hasPassword: boolean;
}

/** Reads a redis:// or rediss:// address, or returns undefined when it is not one. */
export function parseRedisUrl(value: string): RedisAddress | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') return undefined;
  if (!url.hostname) return undefined;
  return { host: url.hostname.replace(/^\[|\]$/g, ''), tls: url.protocol === 'rediss:', hasPassword: url.password !== '' };
}

export const isLocalHost = (host: string): boolean => host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);

interface QueueEnvFields {
  NODE_ENV: string;
  REDIS_URL: string;
  REDIS_ALLOW_INSECURE: boolean;
}

/**
 * In production a Redis on another machine needs a password or TLS (rediss://), because it holds the messages in flight.
 * A Redis on this machine is fine as it is. REDIS_ALLOW_INSECURE=true accepts a private network that is closed by other means.
 */
export function refineQueueEnv(env: QueueEnvFields, ctx: z.RefinementCtx): void {
  if (!env.REDIS_URL) return;
  const address = parseRedisUrl(env.REDIS_URL);
  if (!address) {
    ctx.addIssue({ code: 'custom', path: ['REDIS_URL'], message: 'must look like redis://:password@host:6379 or rediss://... (or be empty)' });
    return;
  }
  if (env.NODE_ENV === 'production' && !address.tls && !address.hasPassword && !isLocalHost(address.host) && !env.REDIS_ALLOW_INSECURE) {
    ctx.addIssue({
      code: 'custom',
      path: ['REDIS_URL'],
      message: 'a Redis on another machine needs a password or TLS (rediss://) in production; set REDIS_ALLOW_INSECURE=true only for a private network',
    });
  }
}
