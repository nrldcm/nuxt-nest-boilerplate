import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, type EntityManager, type QueryRunner } from 'typeorm';

const COOLDOWN_MS = 5_000;
const PROBE_TIMEOUT_MS = 2_000;
const RECENT_WRITE_MS = 2_000;

const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'EPIPE',
  'PROTOCOL_CONNECTION_LOST',
  'POOL_CLOSED',
  'POOL_NONEONLINE',
  'POOL_NOEXIST',
  'ER_CON_COUNT_ERROR',
  'ER_SERVER_SHUTDOWN',
  'ER_ACCESS_DENIED_ERROR',
  'ESOCKET',
  'ECONNCLOSED',
  'ELOGIN',
  'ENOTOPEN',
  '28P01',
  '53300',
  '57P01',
  '57P02',
  '57P03',
  '40001',
  '40P01',
]);
const CONNECTION_MESSAGE = /connection terminated|timeout exceeded when trying to connect|connection error|failed to connect|connection is closed|server has gone away/i;

interface ErrorShape {
  code?: unknown;
  name?: unknown;
  message?: unknown;
  cause?: unknown;
  driverError?: unknown;
}

/** True for failures of the replica itself (unreachable, restarted, out of connections, recovery conflict), not for bad queries. */
export function isReplicaConnectionError(error: unknown, depth = 0): boolean {
  if (typeof error !== 'object' || error === null || depth > 3) return false;
  const e = error as ErrorShape;
  if (typeof e.code === 'string' && (CONNECTION_CODES.has(e.code) || e.code.startsWith('08'))) return true;
  if (e.name === 'ConnectionError') return true;
  if (!(error instanceof QueryFailedError) && typeof e.message === 'string' && CONNECTION_MESSAGE.test(e.message)) return true;
  return isReplicaConnectionError(e.driverError, depth + 1) || isReplicaConnectionError(e.cause, depth + 1);
}

export type ReplicaState = 'disabled' | 'up' | 'down';

export interface ReplicaStatus {
  state: ReplicaState;
  configured: number;
  since?: Date;
  error?: string;
}

/**
 * Runs lag-tolerant reads on a replica and falls back to the primary when the replica
 * is unavailable. Without replicas it runs on the primary, so callers never branch.
 *
 * Use it for read-only work that can be a few hundred milliseconds stale: lists,
 * reports, exports. Never use it inside a transaction or for anything that must see
 * a write that just happened (authentication, tokens, OTP, sessions, permission
 * checks, read-after-write).
 */
@Injectable()
export class ReadReplica {
  private readonly logger = new Logger(ReadReplica.name);
  private down = false;
  private since?: Date;
  private lastError?: string;
  private retryAt = 0;
  private primaryUntil = 0;

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  get enabled(): boolean {
    const options = this.dataSource.options as { replication?: { slaves?: unknown[] } };
    return (options.replication?.slaves?.length ?? 0) > 0;
  }

  /**
   * Calls `work` with an entity manager bound to a replica connection (a primary
   * manager when there is no replica) and always releases the connection. `work` must
   * only read: after a replica connection error it runs again on the primary.
   */
  async run<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    if (!this.enabled || Date.now() < this.primaryUntil || this.suspended()) return work(this.dataSource.manager);
    let runner: QueryRunner | undefined;
    try {
      runner = this.dataSource.createQueryRunner('slave');
      const result = await work(runner.manager);
      this.recovered();
      return result;
    } catch (error) {
      if (!isReplicaConnectionError(error)) throw error;
      this.failed(error);
    } finally {
      await runner?.release();
    }
    return work(this.dataSource.manager);
  }

  /** Keeps `run` on the primary for a short while after a write, until the replica has caught up. Applies to this process only. */
  preferPrimary(forMs = RECENT_WRITE_MS): void {
    this.primaryUntil = Math.max(this.primaryUntil, Date.now() + forMs);
  }

  /** Probes the replica pool, bypassing the cooldown, and updates the status. Never throws. */
  async probe(timeoutMs = PROBE_TIMEOUT_MS): Promise<ReplicaStatus> {
    if (!this.enabled) return this.status();
    let runner: QueryRunner | undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      runner = this.dataSource.createQueryRunner('slave');
      const ping = runner.query('SELECT 1');
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('replica probe timed out'), { code: 'ETIMEDOUT' })), timeoutMs);
      });
      await Promise.race([ping, timeout]);
      this.recovered();
    } catch (error) {
      this.failed(error);
    } finally {
      clearTimeout(timer);
      await runner?.release().catch(() => undefined);
    }
    return this.status();
  }

  status(): ReplicaStatus {
    const options = this.dataSource.options as { replication?: { slaves?: unknown[] } };
    const configured = options.replication?.slaves?.length ?? 0;
    if (configured === 0) return { state: 'disabled', configured };
    return {
      state: this.down ? 'down' : 'up',
      configured,
      ...(this.since && { since: this.since }),
      ...(this.lastError && { error: this.lastError }),
    };
  }

  /** While the replica is down, one caller per cooldown window probes it again; the rest use the primary. */
  private suspended(): boolean {
    if (!this.down) return false;
    const now = Date.now();
    if (now < this.retryAt) return true;
    this.retryAt = now + COOLDOWN_MS;
    return false;
  }

  private failed(error: unknown): void {
    this.retryAt = Date.now() + COOLDOWN_MS;
    this.lastError = error instanceof Error ? error.message : String(error);
    if (this.down) return;
    this.down = true;
    this.since = new Date();
    this.logger.warn(`Read replica unavailable, reading from the primary until it recovers: ${this.lastError}`);
  }

  private recovered(): void {
    if (!this.down) return;
    this.down = false;
    this.since = undefined;
    this.lastError = undefined;
    this.retryAt = 0;
    this.logger.log('Read replica is available again');
  }
}

@Global()
@Module({ providers: [ReadReplica], exports: [ReadReplica] })
export class ReadReplicaModule {}
