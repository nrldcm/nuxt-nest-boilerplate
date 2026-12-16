import type { ResourceType } from './attributes.js';
import type { Condition } from './condition.js';
import type { Residual } from './evaluator.js';
import { residualToSql, UntranslatableConditionError, type SqlContext } from './sql.js';

function context(resourceType: ResourceType = 'users'): SqlContext {
  let next = 0;
  return { resourceType, alias: 'u', escape: (identifier) => `"${identifier}"`, nextParam: () => `p${++next}` };
}

function sql(residual: Residual, resourceType: ResourceType = 'users') {
  return residualToSql(residual, context(resourceType));
}

describe('residualToSql', () => {
  it('translates decided residuals to constant predicates', () => {
    expect(sql(true)).toEqual({ sql: '1=1', params: {} });
    expect(sql(false)).toEqual({ sql: '1=0', params: {} });
  });

  it('uses null-safe predicates for eq and ne', () => {
    expect(sql({ attr: 'resource.department', op: 'eq', value: 'sales' })).toEqual({
      sql: '("u"."department" IS NOT NULL AND "u"."department" = :p1)',
      params: { p1: 'sales' },
    });
    expect(sql({ attr: 'resource.department', op: 'ne', value: 'sales' })).toEqual({
      sql: '("u"."department" IS NULL OR "u"."department" <> :p1)',
      params: { p1: 'sales' },
    });
  });

  it('maps attributes to their registry columns', () => {
    expect(sql({ attr: 'resource.createdById', op: 'exists' }).sql).toBe('("u"."created_by_id" IS NOT NULL)');
    expect(sql({ attr: 'resource.isSystem', op: 'eq', value: true }, 'roles')).toEqual({
      sql: '("u"."is_system" IS NOT NULL AND "u"."is_system" = :p1)',
      params: { p1: true },
    });
    expect(sql({ attr: 'resource.statusCode', op: 'gte', value: 500 }, 'audit-logs').sql).toContain('"u"."status_code" >= :p1');
    expect(sql({ attr: 'resource.actorId', op: 'eq', value: 'x' }, 'audit-trail').sql).toContain('"u"."actor_id" = :p1');
  });

  it.each([
    ['gt', '>'],
    ['gte', '>='],
    ['lt', '<'],
    ['lte', '<='],
  ] as const)('translates %s', (op, symbol) => {
    expect(sql({ attr: 'resource.level', op, value: 200 }, 'roles')).toEqual({
      sql: `("u"."level" IS NOT NULL AND "u"."level" ${symbol} :p1)`,
      params: { p1: 200 },
    });
  });

  it('expands in / nin lists and keeps nin null-safe', () => {
    expect(sql({ attr: 'resource.status', op: 'in', value: ['active', 'pending'] })).toEqual({
      sql: '("u"."status" IS NOT NULL AND "u"."status" IN (:...p1))',
      params: { p1: ['active', 'pending'] },
    });
    expect(sql({ attr: 'resource.status', op: 'nin', value: ['suspended'] })).toEqual({
      sql: '("u"."status" IS NULL OR "u"."status" NOT IN (:...p1))',
      params: { p1: ['suspended'] },
    });
  });

  it('handles empty lists without invalid SQL', () => {
    expect(sql({ attr: 'resource.status', op: 'in', value: [] })).toEqual({ sql: '1=0', params: {} });
    expect(sql({ attr: 'resource.status', op: 'nin', value: [] })).toEqual({ sql: '1=1', params: {} });
  });

  it('composes all, any and not with fresh parameter names', () => {
    const residual: Condition = {
      all: [
        { attr: 'resource.department', op: 'eq', value: 'sales' },
        { any: [{ attr: 'resource.status', op: 'eq', value: 'active' }, { not: { attr: 'resource.email', op: 'eq', value: 'a@b.c' } }] },
      ],
    };
    expect(sql(residual)).toEqual({
      sql:
        '(("u"."department" IS NOT NULL AND "u"."department" = :p1) AND ' +
        '(("u"."status" IS NOT NULL AND "u"."status" = :p2) OR ' +
        '(NOT ("u"."email" IS NOT NULL AND "u"."email" = :p3))))',
      params: { p1: 'sales', p2: 'active', p3: 'a@b.c' },
    });
  });

  it('uses the escape function for alias and column', () => {
    const escaped = residualToSql(
      { attr: 'resource.id', op: 'eq', value: 'x' },
      { resourceType: 'users', alias: 'user', escape: (i) => `[${i}]`, nextParam: () => 'acl_1' },
    );
    expect(escaped.sql).toBe('([user].[id] IS NOT NULL AND [user].[id] = :acl_1)');
  });

  it('never puts values into the SQL text', () => {
    const hostile = "x' OR 1=1 --";
    const result = sql({ attr: 'resource.email', op: 'eq', value: hostile });
    expect(result.sql).not.toContain(hostile);
    expect(result.params.p1).toBe(hostile);
  });

  it.each([
    ['subject attributes', { attr: 'subject.id', op: 'eq', value: 'x' }],
    ['env attributes', { attr: 'env.hour', op: 'gt', value: 1 }],
    ['unresolved refs', { attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } }],
    ['unknown resource attributes', { attr: 'resource.password', op: 'eq', value: 'x' }],
    ['attributes of another resource type', { attr: 'resource.level', op: 'eq', value: 1 }],
    ['contains', { attr: 'resource.email', op: 'contains', value: 'x' }],
    ['cidr', { attr: 'resource.email', op: 'cidr', value: ['10.0.0.0/8'] }],
  ] as const)('refuses %s', (_label, residual) => {
    expect(() => sql(residual as Condition)).toThrow(UntranslatableConditionError);
  });

  it('refuses untranslatable nodes nested inside groups', () => {
    expect(() =>
      sql({ all: [{ attr: 'resource.id', op: 'exists' }, { not: { attr: 'subject.mfa', op: 'eq', value: true } }] }),
    ).toThrow(UntranslatableConditionError);
  });
});
