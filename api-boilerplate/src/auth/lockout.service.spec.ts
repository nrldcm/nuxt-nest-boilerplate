import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { AuditService } from '../audit/audit.service.js';
import type { Env } from '../config/env.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { LockoutService } from './lockout.service.js';

interface Execution {
  set: Record<string, unknown>;
  wheres: string[];
  params: Record<string, unknown>;
  callListeners?: boolean;
  updateEntity?: boolean;
}

class FakeQueryBuilder {
  readonly execution: Execution = { set: {}, wheres: [], params: {} };
  constructor(private readonly users: FakeUsers) {}
  update() {
    return this;
  }
  escape(name: string) {
    return `"${name}"`;
  }
  set(values: Record<string, unknown>) {
    this.execution.set = values;
    return this;
  }
  where(sql: string, params: Record<string, unknown> = {}) {
    this.execution.wheres.push(sql);
    Object.assign(this.execution.params, params);
    return this;
  }
  andWhere(sql: string, params: Record<string, unknown> = {}) {
    return this.where(sql, params);
  }
  callListeners(value: boolean) {
    this.execution.callListeners = value;
    return this;
  }
  updateEntity(value: boolean) {
    this.execution.updateEntity = value;
    return this;
  }
  async execute() {
    this.users.executions.push(this.execution);
    return { affected: 'lockedUntil' in this.execution.set ? this.users.lockAffected : 1 };
  }
}

class FakeUsers {
  row: Partial<UserEntity> | null = null;
  lockAffected = 0;
  lookups: Record<string, unknown>[] = [];
  executions: Execution[] = [];
  update = vi.fn(async (_criteria: unknown, _changes: Partial<UserEntity>) => ({ affected: 1 }));
  createQueryBuilder() {
    return new FakeQueryBuilder(this);
  }
}

function setup(options: { maxAttempts?: number; lockoutMinutes?: number } = {}) {
  const users = new FakeUsers();
  const dataSource = { getRepository: vi.fn(() => users) };
  const audit = { record: vi.fn(async (_entry: unknown) => undefined) };
  const settings = { LOGIN_MAX_ATTEMPTS: options.maxAttempts ?? 5, LOGIN_LOCKOUT_MINUTES: options.lockoutMinutes ?? 15 };
  const config = { get: (key: keyof typeof settings) => settings[key] };
  const service = new LockoutService(dataSource as unknown as DataSource, audit as unknown as AuditService, config as unknown as ConfigService<Env, true>);
  return { service, users, audit };
}

describe('LockoutService.recordFailure', () => {
  it('increments the counter atomically and checks the limit in SQL', async () => {
    const { service, users, audit } = setup({ maxAttempts: 3 });
    await service.recordFailure('u1');
    const [increment, lock] = users.executions;
    expect(increment!.wheres).toEqual(['id = :id']);
    expect(increment!.params).toMatchObject({ id: 'u1' });
    expect(increment!.params.now).toBeInstanceOf(Date);
    const expression = (increment!.set.failedLoginCount as () => string)();
    expect(expression).toBe('CASE WHEN "locked_until" IS NOT NULL AND "locked_until" <= :now THEN 1 ELSE "failed_login_count" + 1 END');
    expect(lock!.params).toMatchObject({ id: 'u1', max: 3 });
    expect(lock!.wheres).toContain('failed_login_count >= :max');
    expect(lock!.wheres).toContain('(locked_until IS NULL OR locked_until <= :now)');
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('locks the account once the limit is reached and audits it', async () => {
    const { service, users, audit } = setup({ maxAttempts: 3, lockoutMinutes: 20 });
    users.lockAffected = 1;
    const before = Date.now();
    await service.recordFailure('u1');
    const lockedUntil = users.executions[1]!.set.lockedUntil as Date;
    expect(lockedUntil.getTime()).toBeGreaterThanOrEqual(before + 20 * 60_000);
    expect(lockedUntil.getTime()).toBeLessThanOrEqual(Date.now() + 20 * 60_000);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:lockout', outcome: 'success', actorId: 'u1', details: { minutes: 20 } }));
  });
});

describe('LockoutService.reserve', () => {
  it('takes a try only while one is left, in one statement', async () => {
    const { service, users } = setup({ maxAttempts: 5 });
    users.lockAffected = 1;
    expect(await service.reserve('u1')).toBe(true);
    const [taken] = users.executions;
    expect(taken!.wheres).toContain('((locked_until IS NULL AND failed_login_count < :max) OR locked_until <= :now)');
    expect((taken!.set.failedLoginCount as () => string)()).toBe('CASE WHEN "locked_until" IS NOT NULL THEN 1 ELSE "failed_login_count" + 1 END');
  });

  it('refuses when every try is in use, and makes sure the lock is on', async () => {
    const { service, users } = setup();
    expect(await service.reserve('u1')).toBe(false);
    expect(users.executions[1]!.wheres).toContain('failed_login_count >= :max');
  });
});
