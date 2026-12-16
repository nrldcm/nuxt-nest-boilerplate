import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { In, IsNull, LessThan, MoreThan, type DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiException } from '../common/http/api-exception.js';
import type { Env } from '../config/env.js';
import { newId } from '../database/columns.js';
import { bootState } from './boot-config.js';
import type { ConfigTarget } from './entities/config-version.entity.js';
import { ServiceInstanceEntity, type InstanceStatus, type RestartMode } from './entities/service-instance.entity.js';
import { effectiveStatus, restartDecision, restartSettled, type RestartTiming } from './restart-plan.js';
import type { RestartInput } from './system.schemas.js';

const STALE_HEARTBEATS = 3;
const RETENTION_MS = 24 * 3600_000;
const PURGE_EVERY_TICKS = 360;
const UNSUPERVISED_MESSAGE =
  'Restarts are turned off because nothing is set up to start the server again after it stops. Set the server up to restart itself, then turn restarts on in its environment settings.';

function appVersion(): string {
  try {
    const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: string };
    return (manifest.version ?? 'unknown').slice(0, 40);
  } catch {
    return 'unknown';
  }
}

export interface RestartRequestResult {
  requestId: string;
  service: ConfigTarget;
  mode: RestartMode;
  instances: number;
  requestedAt: string;
}

type Actor = Pick<AuthUser, 'id'>;

/** Every instance reports into `service_instances`, and acts on a restart request it finds on its own row. */
@Injectable()
export class InstancesService implements OnApplicationBootstrap, OnModuleDestroy {
  readonly id = newId();
  readonly service: ConfigTarget = 'api';
  private readonly logger = new Logger(InstancesService.name);
  private readonly heartbeatMs: number;
  private readonly rollingTimeoutMs: number;
  private readonly supervised: boolean;
  private readonly version = appVersion();
  private readonly startedAt = new Date();
  private timer?: NodeJS.Timeout;
  private registered = false;
  private ticks = 0;
  private warned = false;
  onRestart: (() => void) | undefined;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.heartbeatMs = config.get('SYSTEM_HEARTBEAT_MS', { infer: true });
    this.rollingTimeoutMs = config.get('SYSTEM_ROLLING_TIMEOUT_MS', { infer: true });
    this.supervised = config.get('RESTART_SUPERVISED', { infer: true });
  }

  get restartAvailability(): { available: boolean; reason: string | null } {
    return this.supervised ? { available: true, reason: null } : { available: false, reason: UNSUPERVISED_MESSAGE };
  }

  private timing(now = new Date()): RestartTiming {
    return { now, staleMs: STALE_HEARTBEATS * this.heartbeatMs, rollingTimeoutMs: this.rollingTimeoutMs };
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.register();
    this.timer = setInterval(() => void this.tick(), this.heartbeatMs);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (!this.registered) return;
    await this.dataSource
      .getRepository(ServiceInstanceEntity)
      .update({ id: this.id, status: In<InstanceStatus>(['online', 'draining']) }, { status: 'offline', lastSeenAt: new Date() })
      .catch(() => undefined);
  }

  async register(): Promise<void> {
    try {
      await this.dataSource.getRepository(ServiceInstanceEntity).insert({
        id: this.id,
        service: this.service,
        hostname: hostname().slice(0, 255),
        pid: process.pid,
        version: this.version,
        configVersion: bootState().configVersion,
        startedAt: this.startedAt,
        lastSeenAt: new Date(),
        status: 'online',
        memoryMb: this.memoryMb(),
        restartRequestedAt: null,
        restartMode: null,
        restartRequestId: null,
      });
      this.registered = true;
    } catch (error) {
      this.warnOnce(`Could not register this instance: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }

  async tick(): Promise<void> {
    if (!this.registered) return this.register();
    try {
      const repository = this.dataSource.getRepository(ServiceInstanceEntity);
      await repository.update({ id: this.id }, { lastSeenAt: new Date(), memoryMb: this.memoryMb() });
      const rows = await repository.find({ where: { service: this.service, lastSeenAt: MoreThan(new Date(Date.now() - RETENTION_MS)) } });
      const self = rows.find((row) => row.id === this.id);
      if (!self) return;
      const decision = restartDecision(self, rows, this.timing());
      if (decision === 'go') this.onRestart?.();
      if (decision === 'stalled') await this.abortRequest(self);
      if (++this.ticks % PURGE_EVERY_TICKS === 0) await repository.delete({ lastSeenAt: LessThan(new Date(Date.now() - RETENTION_MS)) });
      this.warned = false;
    } catch (error) {
      this.warnOnce(`Instance heartbeat failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }

  async markStatus(status: InstanceStatus): Promise<void> {
    await this.dataSource.getRepository(ServiceInstanceEntity).update({ id: this.id }, { status, lastSeenAt: new Date() });
  }

  async list(service?: ConfigTarget) {
    const now = new Date();
    const rows = await this.dataSource.getRepository(ServiceInstanceEntity).find({
      where: { ...(service ? { service } : {}), lastSeenAt: MoreThan(new Date(now.getTime() - RETENTION_MS)) },
      order: { startedAt: 'DESC' },
    });
    const timing = this.timing(now);
    return {
      restart: this.restartAvailability,
      items: rows.map((row) => ({
        id: row.id,
        service: row.service,
        hostname: row.hostname,
        pid: row.pid,
        version: row.version,
        configVersion: row.configVersion,
        status: effectiveStatus(row, timing),
        startedAt: row.startedAt.toISOString(),
        lastSeenAt: row.lastSeenAt.toISOString(),
        uptimeSeconds: Math.max(0, Math.floor((now.getTime() - row.startedAt.getTime()) / 1000)),
        memoryMb: row.memoryMb,
        restartRequestedAt: row.restartRequestedAt?.toISOString() ?? null,
        restartMode: row.restartMode,
        current: row.id === this.id,
      })),
    };
  }

  /** Marks instances for restart. Asking again with the same request id changes nothing. */
  async requestRestart(actor: Actor, input: Pick<RestartInput, 'service' | 'mode' | 'reason'> & { instanceId?: string | undefined }, extra: { requestId?: string; scheduledActivityId?: string } = {}): Promise<RestartRequestResult> {
    if (!this.supervised) throw new ApiException(409, 'restart_unsupervised', UNSUPERVISED_MESSAGE);
    const requestId = extra.requestId ?? newId();
    const repository = this.dataSource.getRepository(ServiceInstanceEntity);
    const existing = await repository.find({ where: { restartRequestId: requestId } });
    if (existing.length > 0) {
      return { requestId, service: input.service, mode: existing[0]!.restartMode ?? input.mode, instances: existing.length, requestedAt: existing[0]!.restartRequestedAt!.toISOString() };
    }
    const timing = this.timing();
    const rows = await repository.find({ where: { service: input.service } });
    const live = rows.filter((row) => row.status === 'online' && effectiveStatus(row, timing) === 'online');
    if (live.length === 0) throw new ApiException(409, 'no_instances', `No running ${input.service} server has reported in`);
    if (rows.some((row) => row.restartRequestedAt && ['online', 'draining'].includes(effectiveStatus(row, timing)))) {
      throw new ApiException(409, 'restart_in_progress', 'A restart is already under way. Wait for it to finish.');
    }
    const targets = input.mode === 'single' ? live.filter((row) => row.id === input.instanceId) : live;
    if (targets.length === 0) throw new ApiException(404, 'instance_not_found', 'That server is not running');
    const requestedAt = new Date();
    const claimed = await repository.update({ id: In(targets.map((row) => row.id)), restartRequestedAt: IsNull() }, { restartRequestedAt: requestedAt, restartMode: input.mode, restartRequestId: requestId });
    if (claimed.affected !== undefined && claimed.affected !== targets.length) {
      throw new ApiException(409, 'restart_in_progress', 'A restart is already under way. Wait for it to finish.');
    }
    await this.audit.record({
      action: 'system:restart',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'system',
      resourceId: requestId,
      details: {
        service: input.service,
        mode: input.mode,
        instances: targets.length,
        ...(input.instanceId ? { instanceId: input.instanceId } : {}),
        reason: input.reason,
        ...(extra.scheduledActivityId ? { scheduledActivityId: extra.scheduledActivityId } : {}),
      },
    });
    return { requestId, service: input.service, mode: input.mode, instances: targets.length, requestedAt: requestedAt.toISOString() };
  }

  async isRestartSettled(requestId: string): Promise<boolean> {
    const rows = await this.dataSource.getRepository(ServiceInstanceEntity).find({ where: { service: this.service } });
    return restartSettled(requestId, rows, this.timing());
  }

  private async abortRequest(self: ServiceInstanceEntity): Promise<void> {
    const requestId = self.restartRequestId!;
    const cleared = await this.dataSource.getRepository(ServiceInstanceEntity).update({ restartRequestId: requestId, status: In<InstanceStatus>(['online', 'draining']) }, { restartRequestedAt: null });
    this.logger.error(`Rolling restart ${requestId} stopped: a restarted instance did not come back in time`);
    if ((cleared.affected ?? 0) > 0) {
      await this.audit.record({ action: 'system:restart-stalled', outcome: 'failure', resourceType: 'system', resourceId: requestId, details: { service: self.service } });
    }
  }

  private memoryMb(): number {
    return Math.round(process.memoryUsage.rss() / 1024 / 1024);
  }

  private warnOnce(message: string): void {
    if (this.warned) return;
    this.warned = true;
    this.logger.warn(message);
  }
}
