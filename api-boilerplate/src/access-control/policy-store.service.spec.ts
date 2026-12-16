import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { Env } from '../config/env.js';
import type { PolicyEntity } from '../policies/entities/policy.entity.js';
import { PolicyStore } from './policy-store.service.js';

function policy(overrides: Partial<PolicyEntity> = {}): PolicyEntity {
  return {
    id: 'p1',
    name: 'policy',
    description: '',
    effect: 'deny',
    actions: ['users:delete'],
    condition: null,
    fields: null,
    enabled: true,
    isSystem: false,
    createdById: null,
    updatedById: null,
    ...overrides,
  } as PolicyEntity;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function createStore(rows: () => Promise<PolicyEntity[]>, ttl = 5_000) {
  const findBy = vi.fn(rows);
  const repository = { findBy } as unknown as Repository<PolicyEntity>;
  const config = { get: () => ttl } as unknown as ConfigService<Env, true>;
  return { store: new PolicyStore(repository, config), findBy };
}

describe('PolicyStore', () => {
  let errors: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('loads enabled policies only', async () => {
    const { store, findBy } = createStore(async () => [policy()]);
    const policies = await store.active();
    expect(findBy).toHaveBeenCalledWith({ enabled: true });
    expect(policies).toEqual([
      { id: 'p1', name: 'policy', effect: 'deny', actions: ['users:delete'], condition: null, fields: null, valid: true },
    ]);
  });

  it('caches for the TTL and reloads afterwards', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const { store, findBy } = createStore(async () => [policy()], 5_000);

    await store.active();
    vi.setSystemTime(new Date('2026-01-01T00:00:04.999Z'));
    await store.active();
    expect(findBy).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2026-01-01T00:00:05Z'));
    await store.active();
    expect(findBy).toHaveBeenCalledTimes(2);
  });

  it('never caches when the TTL is 0', async () => {
    const { store, findBy } = createStore(async () => [], 0);
    await store.active();
    await store.active();
    expect(findBy).toHaveBeenCalledTimes(2);
  });

  it('shares one load between concurrent callers', async () => {
    const pending = deferred<PolicyEntity[]>();
    const { store, findBy } = createStore(() => pending.promise);
    const first = store.active();
    const second = store.active();
    pending.resolve([policy()]);
    const [a, b] = await Promise.all([first, second]);
    expect(findBy).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it('reloads after invalidate', async () => {
    let name = 'before';
    const { store, findBy } = createStore(async () => [policy({ name })]);
    expect((await store.active())[0]?.name).toBe('before');
    name = 'after';
    expect((await store.active())[0]?.name).toBe('before');
    store.invalidate();
    expect((await store.active())[0]?.name).toBe('after');
    expect(findBy).toHaveBeenCalledTimes(2);
  });

  it('retries after a failed load', async () => {
    const findBy = vi
      .fn<() => Promise<PolicyEntity[]>>()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce([policy()]);
    const { store } = createStore(findBy);
    await expect(store.active()).rejects.toThrow('db down');
    await expect(store.active()).resolves.toHaveLength(1);
  });

  it.each([
    ['no actions', policy({ actions: [] })],
    ['unknown actions', policy({ actions: ['users:delete', 'users:fly'] })],
    ['actions that are not a list', policy({ actions: null as unknown as string[] })],
    ['a condition invalid for its actions', policy({ actions: ['roles:delete'], condition: { attr: 'resource.department', op: 'exists' } })],
    ['a condition with a bad value', policy({ condition: { attr: 'resource.status', op: 'eq', value: 'gone' } })],
  ])('marks policies with %s invalid and logs them', async (_label, row) => {
    const { store } = createStore(async () => [row]);
    const [compiled] = await store.active();
    expect(compiled?.valid).toBe(false);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('fails closed'));
  });

  it('keeps valid conditional policies valid', async () => {
    const { store } = createStore(async () => [
      policy({ actions: ['users:*'], condition: { not: { attr: 'env.ip', op: 'cidr', value: ['10.0.0.0/8'] } } }),
    ]);
    expect((await store.active())[0]?.valid).toBe(true);
    expect(errors).not.toHaveBeenCalled();
  });
});
