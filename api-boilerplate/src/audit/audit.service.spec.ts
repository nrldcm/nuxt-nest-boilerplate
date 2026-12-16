import { Logger } from '@nestjs/common';
import type { EntityManager, Repository } from 'typeorm';
import { runWithRequestContext } from '../common/request-context.js';
import { AuditService } from './audit.service.js';
import { AuditTrailEntity } from './entities/audit-trail.entity.js';

function setup() {
  const inserted: AuditTrailEntity[] = [];
  const repository = { insert: vi.fn(async (row: AuditTrailEntity) => void inserted.push(row)) };
  const service = new AuditService(repository as unknown as Repository<AuditTrailEntity>);
  return { service, repository, inserted };
}

describe('AuditService', () => {
  afterEach(() => vi.restoreAllMocks());

  it('writes a complete row with defaults', async () => {
    const { service, inserted } = setup();
    await service.record({ action: 'users:create', outcome: 'success' });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      action: 'users:create',
      outcome: 'success',
      actorId: null,
      resourceType: null,
      resourceId: null,
      ip: null,
      userAgent: null,
      requestId: null,
      details: null,
    });
    expect(inserted[0]!.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(inserted[0]!.createdAt).toBeInstanceOf(Date);
  });

  it('takes ip, user agent and request id from the request context', async () => {
    const { service, inserted } = setup();
    await runWithRequestContext({ requestId: 'req-12345678', ip: '10.1.2.3', userAgent: 'curl/8' }, () =>
      service.record({ action: 'auth:login', outcome: 'failure' }),
    );
    expect(inserted[0]).toMatchObject({ ip: '10.1.2.3', userAgent: 'curl/8', requestId: 'req-12345678' });
  });

  it('redacts secret-looking keys at any depth', async () => {
    const { service, inserted } = setup();
    await service.record({
      action: 'users:update',
      outcome: 'success',
      details: {
        email: 'a@example.com',
        password: 'hunter2',
        newPassword: 'x',
        passwordHash: 'h',
        clientSecret: 's',
        accessToken: 't',
        mfaCode: '123456',
        Authorization: 'Bearer x',
        nested: { refresh_token: 'r', keep: 1, deeper: [{ recoveryCode: 'c', ok: true }] },
      },
    });
    expect(inserted[0]!.details).toEqual({
      email: 'a@example.com',
      password: '[REDACTED]',
      newPassword: '[REDACTED]',
      passwordHash: '[REDACTED]',
      clientSecret: '[REDACTED]',
      accessToken: '[REDACTED]',
      mfaCode: '[REDACTED]',
      Authorization: '[REDACTED]',
      nested: { refresh_token: '[REDACTED]', keep: 1, deeper: [{ recoveryCode: '[REDACTED]', ok: true }] },
    });
  });

  it('caps arrays at 50 items and truncates objects nested too deep instead of storing them unredacted', async () => {
    const { service, inserted } = setup();
    const deep = { a: { b: { c: { d: { password: 'x' } } } } };
    await service.record({ action: 'x', outcome: 'success', details: { list: Array.from({ length: 80 }, (_, i) => i), deep } });
    const details = inserted[0]!.details as { list: number[]; deep: unknown };
    expect(details.list).toHaveLength(50);
    expect(details.deep).toEqual({ a: { b: { c: { d: '[TRUNCATED]' } } } });
    expect(JSON.stringify(details)).not.toContain('"x"');
  });

  it('does not mutate the caller details', async () => {
    const { service } = setup();
    const details = { password: 'x', nested: { token: 'y' } };
    await service.record({ action: 'x', outcome: 'success', details });
    expect(details).toEqual({ password: 'x', nested: { token: 'y' } });
  });

  it('writes through the transaction manager and lets failures roll the transaction back', async () => {
    const { service, repository } = setup();
    const managerRepository = { insert: vi.fn(async () => undefined) };
    const manager = { getRepository: vi.fn(() => managerRepository) } as unknown as EntityManager;
    await service.record({ action: 'x', outcome: 'success' }, manager);
    expect(manager.getRepository).toHaveBeenCalledWith(AuditTrailEntity);
    expect(managerRepository.insert).toHaveBeenCalledTimes(1);
    expect(repository.insert).not.toHaveBeenCalled();

    managerRepository.insert.mockRejectedValueOnce(new Error('deadlock'));
    await expect(service.record({ action: 'x', outcome: 'success' }, manager)).rejects.toThrow('deadlock');
  });

  it('logs and swallows failures outside a transaction', async () => {
    const { service, repository } = setup();
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    repository.insert.mockRejectedValueOnce(new Error('db down'));
    await expect(service.record({ action: 'auth:login', outcome: 'failure' })).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('auth:login'), expect.stringContaining('db down'));
  });
});

describe('AuditService readable trail', () => {
  function withUsers(names: Record<string, { firstName: string; lastName: string; email: string }>) {
    const inserted: AuditTrailEntity[] = [];
    const findOne = vi.fn(async ({ where }: { where: { id: string } }) => names[where.id] ?? null);
    const repository = { insert: vi.fn(async (row: AuditTrailEntity) => void inserted.push(row)), manager: { getRepository: () => ({ findOne }) } };
    return { service: new AuditService(repository as unknown as Repository<AuditTrailEntity>), inserted, findOne };
  }

  it('keeps the actor name, the target label and what changed next to the details', async () => {
    const { service, inserted } = withUsers({ a1: { firstName: 'Juan', lastName: 'Dela Cruz', email: 'juan@example.com' } });
    await service.record({
      action: 'users:update',
      outcome: 'success',
      actorId: 'a1',
      details: { keep: 1 },
      targetLabel: 'Maria Santos (maria@example.com)',
      changes: { department: { from: 'Sales', to: 'Marketing' } },
    });
    expect(inserted[0]!.details).toEqual({
      keep: 1,
      trail: { actor: 'Juan Dela Cruz', target: 'Maria Santos (maria@example.com)', changes: { department: { from: 'Sales', to: 'Marketing' } } },
    });
  });

  it('uses the actor name it is given and looks nobody up', async () => {
    const { service, inserted, findOne } = withUsers({});
    await service.record({ action: 'x', outcome: 'success', actorId: 'a1', actorName: 'Juan Dela Cruz' });
    expect(findOne).not.toHaveBeenCalled();
    expect(inserted[0]!.details).toEqual({ trail: { actor: 'Juan Dela Cruz' } });
  });

  it('looks an actor up once for a burst of writes, and inside the caller transaction when there is one', async () => {
    const { service, findOne } = withUsers({ a1: { firstName: 'Juan', lastName: 'Dela Cruz', email: 'juan@example.com' } });
    await service.record({ action: 'x', outcome: 'success', actorId: 'a1' });
    await service.record({ action: 'y', outcome: 'success', actorId: 'a1' });
    expect(findOne).toHaveBeenCalledTimes(1);

    const inTransaction = vi.fn(async () => ({ firstName: 'Ana', lastName: 'Reyes', email: 'ana@example.com' }));
    const insert = vi.fn(async () => undefined);
    const manager = { getRepository: (entity: unknown) => (entity === AuditTrailEntity ? { insert } : { findOne: inTransaction }) } as unknown as EntityManager;
    await service.record({ action: 'z', outcome: 'success', actorId: 'a2' }, manager);
    expect(inTransaction).toHaveBeenCalledTimes(1);
    expect(findOne).toHaveBeenCalledTimes(1);
  });

  it('still writes the entry when the name cannot be looked up', async () => {
    const { service, inserted } = setup();
    await service.record({ action: 'x', outcome: 'success', actorId: 'a1' });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.details).toBeNull();
  });

  it('never keeps the values of a secret field, only that it changed', async () => {
    const { service, inserted } = withUsers({});
    await service.record({
      action: 'users:reset-password',
      outcome: 'success',
      changes: { password: { from: 'old-hash', to: 'new-hash' }, clientSecret: { from: 'a', to: 'b' }, department: { from: 'Sales', to: 'Marketing' } },
    });
    const changes = (inserted[0]!.details as { trail: { changes: Record<string, unknown> } }).trail.changes;
    expect(changes.password).toBe('[REDACTED]');
    expect(changes.clientSecret).toBe('[REDACTED]');
    expect(changes.department).toEqual({ from: 'Sales', to: 'Marketing' });
    expect(JSON.stringify(inserted[0]!.details)).not.toContain('hash');
  });

  it('stores nothing extra when there are no changes, label or actor', async () => {
    const { service, inserted } = withUsers({});
    await service.record({ action: 'x', outcome: 'success', details: { a: 1 }, changes: {} });
    expect(inserted[0]!.details).toEqual({ a: 1 });
  });
});
