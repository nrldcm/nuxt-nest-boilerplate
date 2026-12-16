import { Injectable, Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type { NextFunction, Request, Response } from 'express';
import { LessThan, type Repository } from 'typeorm';
import { getFileLog } from '../common/file-log.js';
import { currentRequest } from '../common/request-context.js';
import type { Env } from '../config/env.js';
import { newId } from '../database/columns.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { AuditLogEntity } from './entities/audit-log.entity.js';

const REDACTED_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-csrf-token',
  'x-xsrf-token',
  // The id of a remembered device and a fresh verification: both would help someone who reads the logs.
  'x-device-id',
  'x-step-up',
  'x-signature-nonce',
]);
const SENSITIVE_QUERY = /pass|secret|token|code|key|signature/i;
const SKIPPED_PATHS = [/^\/api\/health(\/|$)/, /^\/docs(\/|-|$)/, /^\/api\/metrics$/];
const FLUSH_INTERVAL_MS = 1_000;
const BATCH_SIZE = 50;
const MAX_BUFFER = 10_000;
const PURGE_BATCH = 1_000;
const PURGE_MAX_BATCHES = 100;

function truncate(value: string | undefined, max: number): string | null {
  return value ? value.slice(0, max) : null;
}

export function sanitizeHeaders(headers: Request['headers']): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, raw] of Object.entries(headers).slice(0, 50)) {
    if (raw === undefined || name === 'x-response-key' || name === 'x-signature') continue;
    const value = Array.isArray(raw) ? raw.join(', ') : String(raw);
    result[name] = REDACTED_HEADERS.has(name) ? '[REDACTED]' : value.slice(0, 512);
  }
  return result;
}

function sanitizeQuery(query: unknown): Record<string, string> | null {
  if (!query || typeof query !== 'object') return null;
  const entries = Object.entries(query as Record<string, unknown>).slice(0, 30);
  if (entries.length === 0) return null;
  return Object.fromEntries(
    entries.map(([key, value]) => [key.slice(0, 64), SENSITIVE_QUERY.test(key) ? '[REDACTED]' : String(value).slice(0, 256)]),
  );
}

/** The matched route pattern; null for Nest's catch-all 404 handler, the only wildcard route. */
function routeOf(req: Request): string | null {
  const route = (req as Request & { route?: { path?: unknown } }).route;
  if (typeof route?.path !== 'string' || route.path.includes('*')) return null;
  return `${req.baseUrl}${route.path}`.slice(0, 255);
}

/**
 * Records every HTTP request: a row in `audit_logs` (batched, never blocking the
 * response), a structured `http_request` log line for Loki, and Prometheus metrics.
 */
@Injectable()
export class RequestAuditService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('HTTP');
  private readonly buffer: AuditLogEntity[] = [];
  private readonly enabled: boolean;
  private readonly stdout: boolean;
  private readonly retentionDays: number;
  private flushTimer?: NodeJS.Timeout;
  private flushing?: Promise<void>;
  private dropped = 0;

  constructor(
    @InjectRepository(AuditLogEntity) private readonly logs: Repository<AuditLogEntity>,
    private readonly metrics: MetricsService,
    config: ConfigService<Env, true>,
  ) {
    this.enabled = config.get('AUDIT_LOG_ENABLED', { infer: true });
    this.stdout = config.get('AUDIT_LOG_STDOUT', { infer: true });
    this.retentionDays = config.get('AUDIT_LOG_RETENTION_DAYS', { infer: true });
  }

  onModuleInit(): void {
    this.flushTimer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS).unref();
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.flushTimer);
    await this.flush();
  }

  middleware() {
    return (req: Request, res: Response, next: NextFunction): void => {
      const started = process.hrtime.bigint();
      const context = currentRequest();
      res.on('finish', () => {
        const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
        const route = routeOf(req);
        this.metrics.observeRequest(req.method, route ?? 'unmatched', res.statusCode, durationMs / 1000);
        if (SKIPPED_PATHS.some((pattern) => pattern.test(req.path))) return;
        this.capture(req, res, route, Math.round(durationMs), context?.requestId ?? 'unknown');
      });
      next();
    };
  }

  private capture(req: Request, res: Response, route: string | null, durationMs: number, requestId: string): void {
    const user = (req as Request & { user?: { id?: string } | null }).user;
    const contentLength = Number(req.header('content-length'));
    const responseLength = Number(res.getHeader('content-length'));
    const entry: AuditLogEntity = {
      id: newId(),
      requestId,
      method: req.method.slice(0, 10),
      path: req.path.slice(0, 1000),
      route,
      statusCode: res.statusCode,
      durationMs,
      ip: (req.ip ?? '0.0.0.0').slice(0, 64),
      userId: typeof user?.id === 'string' ? user.id : null,
      userAgent: truncate(req.header('user-agent'), 512),
      origin: truncate(req.header('origin'), 255),
      referer: truncate(req.header('referer'), 1000),
      requestBytes: Number.isFinite(contentLength) ? contentLength : null,
      responseBytes: Number.isFinite(responseLength) ? responseLength : null,
      query: sanitizeQuery(req.query),
      headers: sanitizeHeaders(req.headers),
      createdAt: new Date(),
    };

    const files = getFileLog();
    if (this.stdout || files) {
      const { headers: _headers, ...line } = entry;
      const level = entry.statusCode >= 500 ? 'error' : entry.statusCode >= 400 ? 'warn' : 'log';
      const fields = { event: 'http_request', ...line, createdAt: entry.createdAt.toISOString() };
      if (this.stdout) this.logger[level](fields);
      // The request file gets every request, also when the console does not print them (AUDIT_LOG_STDOUT=false).
      files?.http(level, fields);
    }
    if (!this.enabled) return;
    if (this.buffer.length >= MAX_BUFFER) {
      this.dropped += 1;
      return;
    }
    this.buffer.push(entry);
  }

  async flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    if (this.buffer.length === 0) return;
    this.flushing = (async () => {
      while (this.buffer.length > 0) {
        const batch = this.buffer.splice(0, BATCH_SIZE);
        try {
          await this.logs.insert(batch);
        } catch (error) {
          this.dropped += batch.length;
          this.logger.error(`Could not store ${batch.length} audit log rows`, error instanceof Error ? error.stack : error);
          break;
        }
      }
      if (this.dropped > 0) {
        this.logger.warn(`${this.dropped} audit log rows were dropped`);
        this.metrics.countDroppedAuditLogs(this.dropped);
        this.dropped = 0;
      }
    })().finally(() => (this.flushing = undefined));
    return this.flushing;
  }

  /**
   * Deletes the rows older than `days` (the environment value when not given), a batch at a time. Retention is
   * scheduled by AuditRetentionService, which passes the number of days currently set in Settings.
   */
  async purgeExpired(now = new Date(), days = this.retentionDays): Promise<number> {
    if (days <= 0) return 0;
    const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    let purged = 0;
    try {
      for (let batch = 0; batch < PURGE_MAX_BATCHES; batch += 1) {
        const expired = await this.logs.find({
          select: { id: true },
          where: { createdAt: LessThan(cutoff) },
          order: { createdAt: 'ASC' },
          take: PURGE_BATCH,
        });
        if (expired.length === 0) break;
        const result = await this.logs.delete(expired.map((row) => row.id));
        purged += result.affected ?? 0;
        if (expired.length < PURGE_BATCH) break;
      }
    } catch (error) {
      this.logger.error('Audit log retention purge failed', error instanceof Error ? error.stack : error);
    }
    return purged;
  }
}
