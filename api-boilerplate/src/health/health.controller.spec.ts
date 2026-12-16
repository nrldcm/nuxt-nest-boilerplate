import type { HealthCheckService, TypeOrmHealthIndicator } from '@nestjs/terminus';
import type { ReadReplica } from '../database/read-replica.js';
import { DrainState } from '../system/drain-state.js';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  const replica = { enabled: false, probe: vi.fn() } as unknown as ReadReplica;

  it('answers liveness without touching dependencies', () => {
    const health = { check: vi.fn() };
    const database = { pingCheck: vi.fn() };
    const controller = new HealthController(health as unknown as HealthCheckService, database as unknown as TypeOrmHealthIndicator, replica, new DrainState());
    expect(controller.live()).toEqual({ status: 'ok' });
    expect(health.check).not.toHaveBeenCalled();
    expect(database.pingCheck).not.toHaveBeenCalled();
  });

  it('checks the database for readiness with a timeout', async () => {
    const result = { status: 'ok', info: { database: { status: 'up' } }, error: {}, details: { database: { status: 'up' } } };
    const health = { check: vi.fn(async (indicators: (() => Promise<unknown>)[]) => (await Promise.all(indicators.map((i) => i())), result)) };
    const database = { pingCheck: vi.fn(async () => ({ database: { status: 'up' } })) };
    const controller = new HealthController(health as unknown as HealthCheckService, database as unknown as TypeOrmHealthIndicator, replica, new DrainState());
    await expect(controller.ready()).resolves.toBe(result);
    expect(database.pingCheck).toHaveBeenCalledWith('database', { timeout: 2000 });
  });

  it('reports replica state without failing readiness', async () => {
    const probe = vi.fn(async () => ({ state: 'down' as const, configured: 2, error: 'connect ECONNREFUSED 10.0.0.9:5432' }));
    const enabled = { enabled: true, probe } as unknown as ReadReplica;
    const health = { check: vi.fn(async (indicators: (() => Promise<unknown>)[]) => Promise.all(indicators.map((i) => i()))) };
    const database = { pingCheck: vi.fn(async () => ({ database: { status: 'up' } })) };
    const controller = new HealthController(health as unknown as HealthCheckService, database as unknown as TypeOrmHealthIndicator, enabled, new DrainState());
    const results = (await controller.ready()) as unknown as Record<string, unknown>[];
    expect(results[1]).toEqual({ database_replicas: { status: 'up', replica: 'down', configured: 2 } });
    expect(JSON.stringify(results)).not.toContain('ECONNREFUSED');
  });

  it('leaves readiness unchanged without replicas', async () => {
    const health = { check: vi.fn(async (indicators: unknown[]) => indicators.length) };
    const database = { pingCheck: vi.fn() };
    const controller = new HealthController(health as unknown as HealthCheckService, database as unknown as TypeOrmHealthIndicator, replica, new DrainState());
    await expect(controller.ready()).resolves.toBe(1);
  });
});
