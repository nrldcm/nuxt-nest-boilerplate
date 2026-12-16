import { Logger } from '@nestjs/common';
import { QueryFailedError, type DataSource, type EntityManager } from 'typeorm';
import { isReplicaConnectionError, ReadReplica } from './read-replica.js';

const PRIMARY = { id: 'primary' } as unknown as EntityManager;
const REPLICA = { id: 'replica' } as unknown as EntityManager;

function connectionError(code = 'ECONNREFUSED') {
  return Object.assign(new Error(`connect ${code}`), { code });
}

function setup(options: { slaves?: unknown[]; query?: (sql: string) => Promise<unknown> } = {}) {
  const release = vi.fn(async () => undefined);
  const query = vi.fn(options.query ?? (async () => []));
  const createQueryRunner = vi.fn(() => ({ manager: REPLICA, release, query }));
  const dataSource = {
    manager: PRIMARY,
    options: { replication: options.slaves === undefined ? undefined : { master: {}, slaves: options.slaves } },
    createQueryRunner,
  } as unknown as DataSource;
  return { replica: new ReadReplica(dataSource), createQueryRunner, release, query };
}

describe('ReadReplica', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  let log: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads from the primary when no replica is configured', async () => {
    const { replica, createQueryRunner } = setup();
    expect(replica.enabled).toBe(false);
    await expect(replica.run(async (manager) => manager)).resolves.toBe(PRIMARY);
    expect(createQueryRunner).not.toHaveBeenCalled();
    expect(replica.status()).toEqual({ state: 'disabled', configured: 0 });
  });

  it('reads from the primary for a moment after a write, then returns to the replica', async () => {
    vi.useFakeTimers();
    const { replica } = setup({ slaves: [{}] });
    const read = () => replica.run(async (manager) => manager);
    replica.preferPrimary(2_000);
    await expect(read()).resolves.toBe(PRIMARY);
    replica.preferPrimary(100);
    vi.advanceTimersByTime(1_999);
    await expect(read()).resolves.toBe(PRIMARY);
    vi.advanceTimersByTime(1);
    await expect(read()).resolves.toBe(REPLICA);
    expect(replica.status()).toEqual({ state: 'up', configured: 1 });
  });

  it('treats an empty slave list as disabled', () => {
    expect(setup({ slaves: [] }).replica.enabled).toBe(false);
  });

  it('reads from a slave query runner and releases it', async () => {
    const { replica, createQueryRunner, release } = setup({ slaves: [{}] });
    await expect(replica.run(async (manager) => manager)).resolves.toBe(REPLICA);
    expect(createQueryRunner).toHaveBeenCalledWith('slave');
    expect(release).toHaveBeenCalledTimes(1);
    expect(replica.status()).toEqual({ state: 'up', configured: 1 });
  });

  it('releases the runner when the work fails and rethrows query errors without falling back', async () => {
    const { replica, release } = setup({ slaves: [{}] });
    const work = vi.fn(async () => {
      throw new Error('syntax error');
    });
    await expect(replica.run(work)).rejects.toThrow('syntax error');
    expect(work).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(replica.status().state).toBe('up');
  });

  it('falls back to the primary on a connection error and warns once per outage', async () => {
    vi.useFakeTimers();
    const { replica, createQueryRunner, release } = setup({ slaves: [{}] });
    const work = vi.fn(async (manager: EntityManager) => {
      if (manager === REPLICA) throw connectionError();
      return manager;
    });

    await expect(replica.run(work)).resolves.toBe(PRIMARY);
    expect(release).toHaveBeenCalledTimes(1);
    expect(replica.status()).toMatchObject({ state: 'down', configured: 1, error: 'connect ECONNREFUSED' });

    for (let i = 0; i < 5; i += 1) await expect(replica.run(work)).resolves.toBe(PRIMARY);
    expect(createQueryRunner).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(6_000);
    await expect(replica.run(work)).resolves.toBe(PRIMARY);
    expect(createQueryRunner).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('lets a single caller probe a downed replica per cooldown window', async () => {
    vi.useFakeTimers();
    const { replica, createQueryRunner } = setup({ slaves: [{}] });
    const fail = async (manager: EntityManager) => {
      if (manager === REPLICA) throw connectionError();
      return manager;
    };
    await replica.run(fail);
    vi.advanceTimersByTime(6_000);
    await Promise.all([replica.run(fail), replica.run(fail), replica.run(fail)]);
    expect(createQueryRunner).toHaveBeenCalledTimes(2);
  });

  it('returns to the replica once it answers again', async () => {
    vi.useFakeTimers();
    const { replica } = setup({ slaves: [{}] });
    let healthy = false;
    const work = async (manager: EntityManager) => {
      if (manager === REPLICA && !healthy) throw connectionError('ECONNRESET');
      return manager;
    };
    await replica.run(work);
    healthy = true;
    vi.advanceTimersByTime(6_000);
    await expect(replica.run(work)).resolves.toBe(REPLICA);
    expect(replica.status()).toEqual({ state: 'up', configured: 1 });
    expect(log).toHaveBeenCalledWith('Read replica is available again');
    healthy = false;
    await replica.run(work);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('falls back when the slave query runner cannot be created', async () => {
    const { replica, createQueryRunner } = setup({ slaves: [{}] });
    createQueryRunner.mockImplementationOnce(() => {
      throw connectionError('ENOTFOUND');
    });
    await expect(replica.run(async (manager) => manager)).resolves.toBe(PRIMARY);
    expect(replica.status().state).toBe('down');
  });

  describe('probe', () => {
    it('does nothing without a replica', async () => {
      const { replica, createQueryRunner } = setup();
      await expect(replica.probe()).resolves.toEqual({ state: 'disabled', configured: 0 });
      expect(createQueryRunner).not.toHaveBeenCalled();
    });

    it('reports up and releases the connection', async () => {
      const { replica, query, release } = setup({ slaves: [{}, {}] });
      await expect(replica.probe()).resolves.toEqual({ state: 'up', configured: 2 });
      expect(query).toHaveBeenCalledWith('SELECT 1');
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('reports down without throwing when the replica fails or hangs', async () => {
      const failing = setup({ slaves: [{}], query: async () => Promise.reject(connectionError()) });
      await expect(failing.replica.probe()).resolves.toMatchObject({ state: 'down' });

      vi.useFakeTimers();
      const hanging = setup({ slaves: [{}], query: () => new Promise(() => undefined) });
      const probe = hanging.replica.probe(500);
      await vi.advanceTimersByTimeAsync(500);
      await expect(probe).resolves.toMatchObject({ state: 'down', error: 'replica probe timed out' });
      expect(hanging.release).toHaveBeenCalledTimes(1);
    });
  });
});

describe('isReplicaConnectionError', () => {
  const queryFailed = (driverError: object) => new QueryFailedError('SELECT 1', [], Object.assign(new Error('boom'), driverError));

  it.each([
    ['a refused connection', connectionError()],
    ['a pg pool timeout', new Error('timeout exceeded when trying to connect')],
    ['a terminated pg client', new Error('Connection terminated unexpectedly')],
    ['a pg admin shutdown', queryFailed({ code: '57P01' })],
    ['a pg connection exception class', queryFailed({ code: '08006' })],
    ['a pg recovery conflict', queryFailed({ code: '40001' })],
    ['a pg authentication failure', queryFailed({ code: '28P01' })],
    ['a mysql lost connection', queryFailed({ code: 'PROTOCOL_CONNECTION_LOST' })],
    ['a mysql pool without nodes', Object.assign(new Error('Pool does not exist.'), { code: 'POOL_NOEXIST' })],
    ['an mssql connection error', Object.assign(new Error('Failed to connect to host in 15000ms'), { name: 'ConnectionError', code: 'ETIMEOUT' })],
    ['an mssql login failure', queryFailed({ code: 'ELOGIN' })],
    ['a wrapped cause', Object.assign(new Error('wrapper'), { cause: connectionError('ECONNRESET') })],
  ])('recognises %s', (_name, error) => {
    expect(isReplicaConnectionError(error)).toBe(true);
  });

  it.each([
    ['a syntax error', queryFailed({ code: '42601' })],
    ['a statement timeout', queryFailed({ code: '57014' })],
    ['a unique violation', queryFailed({ code: '23505' })],
    ['a plain error', new Error('nope')],
    ['a non-error', 'ECONNREFUSED'],
    ['null', null],
  ])('ignores %s', (_name, error) => {
    expect(isReplicaConnectionError(error)).toBe(false);
  });
});
