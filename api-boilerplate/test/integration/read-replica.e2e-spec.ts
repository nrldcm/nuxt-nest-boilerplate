import { DataSource } from 'typeorm';
import { ADMIN, bearer, createTestApp, createUser, login, type TestApp } from '../app.js';
import { ReadReplica } from '../../dist/database/read-replica.js';

const REPLICATED = Boolean(process.env.DB_READ_REPLICAS);

describe.skipIf(!REPLICATED)(`read replica routing on ${process.env.DB_TYPE}`, () => {
  let t: TestApp;
  let token: string;
  let dataSource: DataSource;
  let replica: ReadReplica;
  const modes: string[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    dataSource = t.app.get(DataSource);
    replica = t.app.get(ReadReplica);
    token = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
    const createQueryRunner = dataSource.createQueryRunner.bind(dataSource);
    dataSource.createQueryRunner = ((mode?: 'master' | 'slave') => {
      modes.push(mode ?? 'master');
      return createQueryRunner(mode);
    }) as DataSource['createQueryRunner'];
  });
  afterAll(() => t.close());

  beforeEach(() => {
    modes.length = 0;
  });

  const slaveReads = () => modes.filter((mode) => mode === 'slave').length;

  it('opens a replicated data source that defaults to the primary', () => {
    expect(replica.enabled).toBe(true);
    expect(dataSource.defaultReplicationModeForReads()).toBe('master');
    expect((dataSource.options as unknown as { replication: { slaves: unknown[] } }).replication.slaves).toHaveLength(1);
  });

  it.each([
    '/api/v1/users',
    '/api/v1/roles',
    '/api/v1/policies',
    '/api/v1/audit-trail',
    '/api/v1/audit-logs',
    '/api/v1/audit-logs/summary',
  ])('serves %s from a replica', async (path) => {
    const res = await t.http().get(path).set(bearer(token));
    expect(res.status).toBe(200);
    expect(slaveReads()).toBe(1);
  });

  it('keeps single-record reads and writes on the primary', async () => {
    const created = await createUser(t, token);
    const res = await t.http().get(`/api/v1/users/${created.id}`).set(bearer(token));
    expect(res.status).toBe(200);
    expect(res.body.email).toBe(created.email);
    expect(slaveReads()).toBe(0);
  });

  it('keeps authentication on the primary', async () => {
    const created = await createUser(t, token);
    modes.length = 0;
    const tokens = await login(t, created.email, created.password);
    expect((await t.http().get('/api/v1/auth/me').set(bearer(tokens.accessToken))).status).toBe(200);
    expect(slaveReads()).toBe(0);
  });

  it('lists a user created a moment ago', async () => {
    const created = await createUser(t, token);
    const res = await t.http().get('/api/v1/users').query({ search: created.email }).set(bearer(token));
    expect(res.body.items.map((u: { id: string }) => u.id)).toContain(created.id);
  });

  it('reports replica status on the readiness probe without failing it', async () => {
    const res = await t.http().get('/api/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.details.database_replicas).toMatchObject({ status: 'up', replica: 'up', configured: 1 });
  });
});
