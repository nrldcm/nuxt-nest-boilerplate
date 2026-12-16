import { Controller, Get, Inject, Module, Optional, VERSION_NEUTRAL } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { HealthCheck, HealthCheckService, TerminusModule, TypeOrmHealthIndicator, type HealthIndicatorFunction, type HealthIndicatorResult } from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import { z } from 'zod';
import { ReadReplica } from '../database/read-replica.js';
import { NOTIFICATION_QUEUE, type NotificationQueue } from '../notifications/queue/queue-port.js';
import { DrainState } from '../system/drain-state.js';

const livenessSchema = z.object({ status: z.literal('ok') }).meta({ id: 'Liveness' });
const readinessSchema = z
  .object({
    status: z.string(),
    info: z.record(z.string(), z.unknown()).optional(),
    error: z.record(z.string(), z.unknown()).optional(),
    details: z.record(z.string(), z.unknown()),
  })
  .meta({ id: 'Readiness' });

@ApiTags('Health')
@Public()
@SkipThrottle()
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly database: TypeOrmHealthIndicator,
    private readonly replica: ReadReplica,
    private readonly drain: DrainState,
    @Optional() @Inject(NOTIFICATION_QUEUE) private readonly queue: NotificationQueue | null = null,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Liveness probe', description: 'No dependencies are checked.' })
  @ApiOkResponse({ standardSchema: livenessSchema })
  live() {
    return { status: 'ok' as const };
  }

  @Get('ready')
  @HealthCheck()
  @ApiOperation({
    summary: 'Readiness probe',
    description:
      'Checks the database connection. When read replicas are configured their state is reported as database_replicas but never fails readiness: reads fall back to the primary. When the Redis queue is configured its state is reported as notification_queue, also without failing readiness.',
  })
  @ApiOkResponse({ standardSchema: readinessSchema })
  @ApiServiceUnavailableResponse({ description: 'A dependency is down or the app is shutting down', standardSchema: readinessSchema })
  ready() {
    const checks: HealthIndicatorFunction[] = [() => this.database.pingCheck('database', { timeout: 2000 })];
    if (this.drain.draining) checks.push(() => this.drainCheck());
    if (this.replica.enabled) checks.push(() => this.replicaCheck());
    if (this.queue) checks.push(() => this.queueCheck());
    return this.health.check(checks);
  }

  private drainCheck(): HealthIndicatorResult {
    return { server: { status: 'down', message: 'Shutting down' } };
  }

  /** Never fails readiness: while Redis is down messages wait in the outbox and the retry loop sends them. */
  private async queueCheck(): Promise<HealthIndicatorResult> {
    const state = await this.queue!.state();
    return { notification_queue: { status: 'up', queue: state.up ? 'up' : 'down', worker: state.worker, waiting: state.waiting, active: state.active } };
  }

  private async replicaCheck(): Promise<HealthIndicatorResult> {
    const { state, configured } = await this.replica.probe();
    return { database_replicas: { status: 'up', replica: state, configured } };
  }
}

@Module({
  imports: [TerminusModule.forRoot({ gracefulShutdownTimeoutMs: 2000, logger: false })],
  controllers: [HealthController],
})
export class HealthModule {}
