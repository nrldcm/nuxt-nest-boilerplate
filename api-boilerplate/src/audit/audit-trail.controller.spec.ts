import { NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { AccessControlService } from '../access-control/access-control.service.js';
import type { PolicyStore } from '../access-control/policy-store.service.js';
import type { AuthUser, Grant } from '../auth/auth-user.js';
import { AuditTrailQueryService, auditTrailEntrySchema, listAuditTrailQuerySchema } from './audit-trail.controller.js';
import type { AuditService } from './audit.service.js';
import type { AuditTrailEntity } from './entities/audit-trail.entity.js';
import { primaryReadReplica } from '../database/read-replica.testing.js';

class FakeQueryBuilder {
  calls: unknown[][] = [];
  constructor(private readonly result: unknown) {}
  private chain(...call: unknown[]) {
    this.calls.push(call);
    return this;
  }
  andWhere(sql: string, params?: object) { return this.chain('andWhere', sql, params); }
  orderBy(...args: unknown[]) { return this.chain('orderBy', ...args); }
  addOrderBy(...args: unknown[]) { return this.chain('addOrderBy', ...args); }
  skip(n: number) { return this.chain('skip', n); }
  take(n: number) { return this.chain('take', n); }
  escape(name: string) { return `"${name}"`; }
  async getManyAndCount() { return this.result; }
  async getOne() { return this.result; }
  params() {
    return Object.assign({}, ...this.calls.filter((c) => c[0] === 'andWhere').map((c) => c[2] ?? {}));
  }
  sql() {
    return this.calls.filter((c) => c[0] === 'andWhere').map((c) => c[1]);
  }
}

function actor(grants: Grant[]): AuthUser {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'a@example.com',
    firstName: 'A',
    lastName: 'B',
    department: null,
    status: 'active',
    roles: [],
    level: 300,
    isSuperAdmin: false,
    grants,
    mfa: false,
  };
}

const AUDITOR = actor([{ permission: 'audit-trail:read', condition: null, fields: null, role: 'auditor' }]);

const ENTRY: AuditTrailEntity = {
  id: '22222222-2222-4222-8222-222222222222',
  actorId: AUDITOR.id,
  action: 'users:update',
  resourceType: 'users',
  resourceId: '33333333-3333-4333-8333-333333333333',
  outcome: 'success',
  ip: '10.0.0.1',
  userAgent: 'curl/8',
  requestId: 'req-1',
  details: { changed: { firstName: { from: 'A', to: 'B' } } },
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
};

function setup(result: unknown) {
  const builders: FakeQueryBuilder[] = [];
  const repository = {
    createQueryBuilder: () => {
      const qb = new FakeQueryBuilder(result);
      builders.push(qb);
      return qb;
    },
  };
  const access = new AccessControlService({ active: async () => [] } as unknown as PolicyStore, { record: async () => undefined } as unknown as AuditService, { scheduleTimeZone: () => 'Asia/Manila' } as never);
  return { service: new AuditTrailQueryService(repository as unknown as Repository<AuditTrailEntity>, access, primaryReadReplica({ getRepository: () => repository })), builders };
}

describe('listAuditTrailQuerySchema', () => {
  it('parses filters and rejects unknown outcomes or keys', () => {
    expect(listAuditTrailQuerySchema.parse({ outcome: 'denied', action: ' users:update ' })).toEqual({
      page: 1,
      limit: 20,
      outcome: 'denied',
      action: 'users:update',
    });
    expect(listAuditTrailQuerySchema.safeParse({ outcome: 'maybe' }).success).toBe(false);
    expect(listAuditTrailQuerySchema.safeParse({ actorId: 'x' }).success).toBe(false);
    expect(listAuditTrailQuerySchema.safeParse({ sort: 'ip' }).success).toBe(false);
  });
});

describe('AuditTrailQueryService', () => {
  it('lists with every filter and serializes dates', async () => {
    const { service, builders } = setup([[ENTRY], 41]);
    const query = listAuditTrailQuerySchema.parse({
      page: '2',
      limit: '20',
      actorId: AUDITOR.id,
      action: 'users:update',
      resourceType: 'users',
      resourceId: ENTRY.resourceId,
      outcome: 'success',
      requestId: 'req-1',
      from: '2026-12-01T00:00:00Z',
      to: '2026-12-02T00:00:00Z',
    });
    const page = await service.list(AUDITOR, query);
    expect(builders[0]!.params()).toEqual({
      actorId: AUDITOR.id,
      action: 'users:update',
      resourceType: 'users',
      resourceId: ENTRY.resourceId,
      outcome: 'success',
      requestId: 'req-1',
      from: new Date('2026-12-01T00:00:00Z'),
      to: new Date('2026-12-02T00:00:00Z'),
    });
    expect(builders[0]!.calls).toContainEqual(['skip', 20]);
    expect(page).toMatchObject({ total: 41, totalPages: 3, page: 2 });
    expect(auditTrailEntrySchema.safeParse(page.items[0]).success).toBe(true);
    expect(page.items[0]!.createdAt).toBe('2026-12-01T10:00:00.000Z');
  });

  it('returns nothing without audit-trail:read', async () => {
    const { service, builders } = setup([[], 0]);
    await service.list(actor([]), listAuditTrailQuerySchema.parse({}));
    expect(builders[0]!.sql()).toEqual(['1=0']);
  });

  it('scopes conditional readers', async () => {
    const own = actor([
      { permission: 'audit-trail:read', condition: { attr: 'resource.actorId', op: 'eq', value: { ref: 'subject.id' } }, fields: null, role: 'x' },
    ]);
    const { service, builders } = setup([[], 0]);
    await service.list(own, listAuditTrailQuerySchema.parse({}));
    expect(String(builders[0]!.sql()[0])).toContain('"actor_id"');
  });

  it('gets one entry or answers 404', async () => {
    await expect(setup(ENTRY).service.get(AUDITOR, ENTRY.id)).resolves.toMatchObject({ id: ENTRY.id });
    await expect(setup(null).service.get(AUDITOR, ENTRY.id)).rejects.toBeInstanceOf(NotFoundException);
  });
});
