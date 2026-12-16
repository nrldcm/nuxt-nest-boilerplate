import type { ConfigService } from '@nestjs/config';
import type { HttpAdapterHost } from '@nestjs/core';
import { EventEmitter } from 'node:events';
import type { DataSource } from 'typeorm';
import { DrainState } from './drain-state.js';
import type { InstancesService } from './instances.service.js';
import { ProcessControl } from './process-control.js';
import { RestartService } from './restart.service.js';

class FakeServer extends EventEmitter {
  listening = true;
  closed = false;
  allClosed = false;
  constructor(private readonly finishes: boolean) {
    super();
  }
  close(callback: () => void) {
    this.closed = true;
    if (this.finishes) setImmediate(callback);
    return this;
  }
  closeIdleConnections() {}
  closeAllConnections() {
    this.allClosed = true;
  }
}

function setup(options: { server?: FakeServer | null; drainMs?: number; markFails?: boolean } = {}) {
  const order: string[] = [];
  const instances = {
    onRestart: undefined as (() => void) | undefined,
    markStatus: vi.fn(async (status: string) => {
      order.push(`mark:${status}`);
      if (options.markFails) throw new Error('database is gone');
    }),
  };
  const dataSource = { isInitialized: true, destroy: vi.fn(async () => void order.push('destroy')) };
  const processControl = new ProcessControl();
  const exit = vi.fn((code: number) => void order.push(`exit:${code}`));
  processControl.exit = exit;
  const drain = new DrainState();
  const server = options.server === undefined ? new FakeServer(true) : options.server;
  const service = new RestartService(
    instances as unknown as InstancesService,
    drain,
    { httpAdapter: server ? { getHttpServer: () => server } : undefined } as unknown as HttpAdapterHost,
    processControl,
    dataSource as unknown as DataSource,
    { get: () => options.drainMs ?? 30_000 } as unknown as ConfigService<never, true>,
  );
  return { service, instances, order, drain, server, exit, dataSource };
}

describe('RestartService', () => {
  it('stops taking requests, closes the pools and exits with code 0, in that order', async () => {
    const { service, order, drain, server } = setup();
    await service.restart();
    expect(order).toEqual(['mark:draining', 'mark:restarting', 'destroy', 'exit:0']);
    expect(drain.draining).toBe(true);
    expect(server?.closed).toBe(true);
    expect(server?.allClosed).toBe(false);
  });

  it('starts when the instance registry asks for it, and only once', async () => {
    const { service, instances, exit } = setup();
    instances.onRestart?.();
    instances.onRestart?.();
    await service.restart();
    expect(exit).toHaveBeenCalledTimes(1);
    expect(instances.markStatus).toHaveBeenCalledTimes(2);
  });

  it('closes the remaining connections once the drain time is up', async () => {
    const { service, server, exit } = setup({ server: new FakeServer(false), drainMs: 20 });
    await service.restart();
    expect(server?.allClosed).toBe(true);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('still exits when the status cannot be written or no server is listening', async () => {
    const failing = setup({ markFails: true, server: null });
    await failing.service.restart();
    expect(failing.exit).toHaveBeenCalledWith(0);
    const idle = new FakeServer(true);
    idle.listening = false;
    const quiet = setup({ server: idle });
    await quiet.service.restart();
    expect(idle.closed).toBe(false);
    expect(quiet.exit).toHaveBeenCalledWith(0);
  });

  it('does not close a database that is already closed', async () => {
    const { service, dataSource } = setup();
    dataSource.isInitialized = false;
    await service.restart();
    expect(dataSource.destroy).not.toHaveBeenCalled();
  });
});
