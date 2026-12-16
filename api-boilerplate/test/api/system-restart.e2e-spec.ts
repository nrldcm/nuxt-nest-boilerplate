import { DataSource } from 'typeorm';
import { ScheduledActivityEntity } from '../../dist/schedule/entities/scheduled-activity.entity.js';
import { RunnerService } from '../../dist/schedule/runner.service.js';
import { ServiceInstanceEntity } from '../../dist/system/entities/service-instance.entity.js';
import { InstancesService } from '../../dist/system/instances.service.js';
import { DrainState } from '../../dist/system/drain-state.js';
import { ProcessControl } from '../../dist/system/process-control.js';
import { bearer, createTestApp, type TestApp } from '../app.js';
import { adminToken, randomSuffix, userWithRole, waitFor } from './helpers.js';

vi.hoisted(() => {
  process.env.RESTART_SUPERVISED = 'true';
  process.env.SYSTEM_HEARTBEAT_MS = '60000';
});

const MIN = 60_000;

describe('restarting servers', () => {
  let t: TestApp;
  let admin: string;
  let operator: string;
  let dataSource: DataSource;
  let instances: InstancesService;
  let exit: ReturnType<typeof vi.fn>;
  let go: ReturnType<typeof vi.fn>;
  let realRestart: (() => void) | undefined;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    operator = (await userWithRole(t, admin, 'developer')).token;
    dataSource = t.app.get(DataSource);
    instances = t.app.get(InstancesService);
    exit = vi.fn();
    t.app.get(ProcessControl).exit = exit as never;
    realRestart = instances.onRestart;
    go = vi.fn();
    instances.onRestart = go as never;
  });
  afterAll(async () => {
    await t.close();
  });

  const restart = (body: object) => t.http().post('/api/v1/system/restart').set(bearer(operator)).send({ reason: 'Picking up new settings', ...body });
  const rows = () => dataSource.getRepository(ServiceInstanceEntity).find({ where: { service: 'api' } });
  const self = () => dataSource.getRepository(ServiceInstanceEntity).findOneByOrFail({ id: instances.id });

  async function fakeInstance(patch: Partial<ServiceInstanceEntity> = {}) {
    const row = { id: crypto.randomUUID(), service: 'api' as const, hostname: 'peer', pid: 1, version: '1.0.0', configVersion: 0, startedAt: new Date(Date.now() - 3600_000), lastSeenAt: new Date(), status: 'online' as const, memoryMb: 100, restartRequestedAt: null, restartMode: null, restartRequestId: null, ...patch };
    await dataSource.getRepository(ServiceInstanceEntity).insert(row);
    return row;
  }
  const clear = async () => {
    if (!dataSource.isInitialized) return;
    await dataSource.getRepository(ServiceInstanceEntity).update({ id: instances.id }, { restartRequestedAt: null, restartMode: null, restartRequestId: null, status: 'online' });
    await dataSource.getRepository(ServiceInstanceEntity).delete({ hostname: 'peer' });
    go.mockClear();
    exit.mockClear();
  };
  afterEach(clear);

  it('is refused when another restart is under way, or the instance is unknown', async () => {
    const second = await fakeInstance();
    expect((await restart({ service: 'api', mode: 'single', instanceId: crypto.randomUUID() }).expect(404)).body.errorCode).toBe('instance_not_found');
    await restart({ service: 'api', mode: 'single', instanceId: second.id }).expect(202);
    expect((await restart({ service: 'api', mode: 'all' }).expect(409)).body.errorCode).toBe('restart_in_progress');
  });

  it('restarts only the instance that was named', async () => {
    const other = await fakeInstance();
    const res = await restart({ service: 'api', mode: 'single', instanceId: other.id }).expect(202);
    expect(res.body.instances).toBe(1);
    expect((await self()).restartRequestedAt).toBeNull();
    expect((await rows()).find((row) => row.id === other.id)?.restartRequestId).toBe(res.body.requestId);
    await instances.tick();
    expect(go).not.toHaveBeenCalled();
  });

  it('restarts instances one at a time in rolling mode', async () => {
    const other = await fakeInstance({ startedAt: new Date(Date.now() - 2 * 3600_000) });
    const res = await restart({ service: 'api', mode: 'rolling' }).expect(202);
    expect(res.body.instances).toBe(2);
    await instances.tick();
    expect(go).not.toHaveBeenCalled();
    await dataSource.getRepository(ServiceInstanceEntity).update({ id: other.id }, { status: 'restarting' });
    await dataSource.getRepository(ServiceInstanceEntity).insert({ ...other, id: crypto.randomUUID(), status: 'online', startedAt: new Date(), restartRequestedAt: null, restartMode: null, restartRequestId: null });
    await instances.tick();
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('stops a rolling restart whose replacement does not come back', async () => {
    await fakeInstance({ startedAt: new Date(Date.now() - 2 * 3600_000), restartRequestedAt: new Date(Date.now() - 20 * MIN), restartMode: 'rolling', restartRequestId: 'stalled-request', status: 'restarting', lastSeenAt: new Date(Date.now() - 15 * MIN) });
    await dataSource.getRepository(ServiceInstanceEntity).update({ id: instances.id }, { startedAt: new Date(Date.now() - 60 * MIN), restartRequestedAt: new Date(Date.now() - 20 * MIN), restartMode: 'rolling', restartRequestId: 'stalled-request' });
    await instances.tick();
    expect(go).not.toHaveBeenCalled();
    expect((await self()).restartRequestedAt).toBeNull();
    const audit = await t.http().get('/api/v1/audit-trail').query({ action: 'system:restart-stalled', resourceId: 'stalled-request' }).set(bearer(operator)).expect(200);
    expect(audit.body.items).toHaveLength(1);
  });

  it('shows each instance with its status, uptime, versions and memory', async () => {
    await fakeInstance({ lastSeenAt: new Date(Date.now() - 10 * MIN) });
    const res = await t.http().get('/api/v1/system/instances').query({ service: 'api' }).set(bearer(operator)).expect(200);
    expect(res.body.restart).toEqual({ available: true, reason: null });
    const current = res.body.items.find((i: { current: boolean }) => i.current);
    expect(current).toMatchObject({ status: 'online', pid: process.pid, uptimeSeconds: expect.any(Number), configVersion: expect.any(Number), version: expect.any(String) });
    expect(res.body.items.find((i: { hostname: string }) => i.hostname === 'peer').status).toBe('offline');
  });

  it('runs a scheduled restart, and finishes the activity once the servers are back', async () => {
    const activity = (await t.http().post('/api/v1/system/activities').set(bearer(operator)).send({ type: 'restart', title: `Nightly ${randomSuffix()}`, startsAt: new Date(Date.now() + 3600_000).toISOString(), payload: { service: 'api', mode: 'all' } }).expect(201)).body;
    await dataSource.getRepository(ScheduledActivityEntity).update({ id: activity.id }, { startsAt: new Date(Date.now() - MIN) });
    const runner = t.app.get(RunnerService);
    await runner.tick();
    const started = (await t.http().get(`/api/v1/system/activities/${activity.id}`).set(bearer(operator)).expect(200)).body;
    expect(started).toMatchObject({ status: 'in_progress', result: { outcome: 'restart-requested' } });
    expect((await self()).restartRequestId).toBe(activity.id);

    await runner.tick();
    expect((await t.http().get(`/api/v1/system/activities/${activity.id}`).set(bearer(operator)).expect(200)).body.status).toBe('in_progress');

    await dataSource.getRepository(ServiceInstanceEntity).update({ id: instances.id }, { status: 'restarting' });
    await dataSource.getRepository(ServiceInstanceEntity).insert({
      id: crypto.randomUUID(), service: 'api', hostname: 'peer', pid: 2, version: '1.0.0', configVersion: 0, startedAt: new Date(), lastSeenAt: new Date(), status: 'online', memoryMb: 90,
      restartRequestedAt: null, restartMode: null, restartRequestId: null,
    });
    await runner.tick();
    expect((await t.http().get(`/api/v1/system/activities/${activity.id}`).set(bearer(operator)).expect(200)).body).toMatchObject({ status: 'completed' });
  });

  it('asks again with the same request id and gets the same answer', async () => {
    const first = await instances.requestRestart({ id: 'actor' }, { service: 'api', mode: 'all', reason: 'Once only please' }, { requestId: 'fixed-request-id' });
    const again = await instances.requestRestart({ id: 'actor' }, { service: 'api', mode: 'all', reason: 'Once only please' }, { requestId: 'fixed-request-id' });
    expect(again).toEqual(first);
    const audit = await t.http().get('/api/v1/audit-trail').query({ action: 'system:restart', resourceId: 'fixed-request-id' }).set(bearer(operator)).expect(200);
    expect(audit.body.items).toHaveLength(1);
  });
  it('drains, closes the pools and exits with code 0 (last: it ends this app)', async () => {
    instances.onRestart = realRestart;
    const statuses: string[] = [];
    const mark = instances.markStatus.bind(instances);
    instances.markStatus = async (status) => {
      statuses.push(status);
      await mark(status);
    };
    const res = await restart({ service: 'api', mode: 'all' }).expect(202);
    expect(res.body).toMatchObject({ service: 'api', mode: 'all', instances: expect.any(Number) });
    expect(res.body.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await self()).restartRequestId).toBe(res.body.requestId);
    expect(exit).not.toHaveBeenCalled();

    await instances.tick();
    await waitFor(async () => (exit.mock.calls.length > 0 ? true : undefined));
    expect(exit).toHaveBeenCalledWith(0);
    expect(statuses).toEqual(['draining', 'restarting']);
    expect(t.app.get(DrainState).draining).toBe(true);
    expect(dataSource.isInitialized).toBe(false);
    expect((await t.http().get('/api/health/ready')).status).toBe(503);
  });
});
