import { isIP } from 'node:net';
import { z } from 'zod';
import { parseCidrs } from '../access-control/condition.js';
import { isTimeZone } from '../common/time-zone.js';

const bool = (fallback: boolean) => z.stringbool().default(fallback);
const int = (min: number, max: number, fallback: number) => z.coerce.number().int().min(min).max(max).default(fallback);

function normalizeCidr(entry: string): string {
  if (entry.includes('/')) return entry;
  return `${entry}/${isIP(entry) === 4 ? 32 : 128}`;
}

const cidrList = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map(normalizeCidr),
  )
  .refine((list) => list.every((entry) => parseCidrs(entry) !== null), 'must be a comma-separated list of CIDRs such as 10.0.0.0/8');

export const systemEnvShape = {
  SYSTEM_CONSOLE_ENABLED: bool(false),
  SYSTEM_CONSOLE_IP_ALLOWLIST: cidrList,
  SYSTEM_CONFIG_APPROVALS: int(1, 2, 1),
  SYSTEM_CONFIG_SAFE_MODE: bool(false),
  CONFIG_MASTER_KEY: z
    .string()
    .refine((value) => Buffer.byteLength(value) >= 32, 'must be at least 32 bytes (openssl rand -base64 48)')
    .optional(),
  RESTART_SUPERVISED: bool(false),
  SYSTEM_DRAIN_TIMEOUT_MS: int(1000, 120_000, 30_000),
  SYSTEM_HEARTBEAT_MS: int(1000, 60_000, 10_000),
  SYSTEM_ROLLING_TIMEOUT_MS: int(10_000, 1_800_000, 180_000),

  SCHEDULER_ENABLED: bool(true),
  SCHEDULER_TICK_MS: int(1000, 300_000, 15_000),
  SCHEDULER_LEASE_SECONDS: int(10, 600, 60),
  SCHEDULE_DEFAULT_TIMEZONE: z.string().default('Asia/Manila').refine(isTimeZone, 'must be an IANA time zone such as Asia/Manila'),
  SCHEDULE_MISSED_GRACE_MINUTES: int(1, 1440, 30),
};

interface SystemEnvFields {
  SYSTEM_CONSOLE_ENABLED: boolean;
  CONFIG_MASTER_KEY?: string | undefined;
}

export function refineSystemEnv(env: SystemEnvFields, ctx: z.RefinementCtx): void {
  if (env.SYSTEM_CONSOLE_ENABLED && !env.CONFIG_MASTER_KEY) {
    ctx.addIssue({ code: 'custom', path: ['CONFIG_MASTER_KEY'], message: 'required when SYSTEM_CONSOLE_ENABLED=true' });
  }
}
