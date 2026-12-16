import type { EnvironmentAttributes, SubjectAttributes } from './attributes.js';
import type { Condition } from './condition.js';
import { compare, evaluate, type AttributeBag } from './evaluator.js';

const subject: SubjectAttributes = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'ana@example.com',
  department: 'sales',
  status: 'active',
  roles: ['manager', 'user'],
  level: 200,
  mfa: false,
};
const env: EnvironmentAttributes = { ip: '10.1.2.3', hour: 9, dayOfWeek: 2, localHour: 17, localDay: 2 };

function bag(resource?: Record<string, unknown>, overrides: Partial<SubjectAttributes> = {}): AttributeBag {
  return { subject: { ...subject, ...overrides }, env, resource };
}

describe('compare', () => {
  it('exists', () => {
    expect(compare('exists', 'x', undefined)).toBe(true);
    expect(compare('exists', 0, undefined)).toBe(true);
    expect(compare('exists', false, undefined)).toBe(true);
    expect(compare('exists', null, undefined)).toBe(false);
    expect(compare('exists', undefined, undefined)).toBe(false);
  });

  it('eq is strict and false for null', () => {
    expect(compare('eq', 'a', 'a')).toBe(true);
    expect(compare('eq', 'a', 'b')).toBe(false);
    expect(compare('eq', 1, '1')).toBe(false);
    expect(compare('eq', null, null)).toBe(false);
    expect(compare('eq', undefined, undefined)).toBe(false);
  });

  it('ne is true for null, like SQL "IS NULL OR <>"', () => {
    expect(compare('ne', 'a', 'b')).toBe(true);
    expect(compare('ne', 'a', 'a')).toBe(false);
    expect(compare('ne', null, 'a')).toBe(true);
  });

  it('in / nin', () => {
    expect(compare('in', 'a', ['a', 'b'])).toBe(true);
    expect(compare('in', 'c', ['a', 'b'])).toBe(false);
    expect(compare('in', null, ['a'])).toBe(false);
    expect(compare('in', 'a', 'a')).toBe(false);
    expect(compare('nin', 'c', ['a', 'b'])).toBe(true);
    expect(compare('nin', 'a', ['a', 'b'])).toBe(false);
    expect(compare('nin', null, ['a'])).toBe(true);
  });

  it.each([
    ['gt', 2, 1, true],
    ['gt', 1, 1, false],
    ['gte', 1, 1, true],
    ['gte', 0, 1, false],
    ['lt', 0, 1, true],
    ['lt', 1, 1, false],
    ['lte', 1, 1, true],
    ['lte', 2, 1, false],
  ] as const)('%s(%s, %s) = %s', (op, left, right, expected) => {
    expect(compare(op, left, right)).toBe(expected);
  });

  it.each(['gt', 'gte', 'lt', 'lte'] as const)('%s is false for non-numbers', (op) => {
    expect(compare(op, '2', 1)).toBe(false);
    expect(compare(op, null, 1)).toBe(false);
    expect(compare(op, 1, '1')).toBe(false);
  });

  it('contains', () => {
    expect(compare('contains', ['a', 'b'], 'a')).toBe(true);
    expect(compare('contains', ['a', 'b'], 'c')).toBe(false);
    expect(compare('contains', 'abc', 'a')).toBe(false);
    expect(compare('contains', null, 'a')).toBe(false);
  });

  it('cidr', () => {
    expect(compare('cidr', '10.1.2.3', ['10.0.0.0/8'])).toBe(true);
    expect(compare('cidr', '11.1.2.3', ['10.0.0.0/8'])).toBe(false);
    expect(compare('cidr', '::1', ['::1/128'])).toBe(true);
    expect(compare('cidr', 'fd00::5', ['fc00::/7'])).toBe(true);
    expect(compare('cidr', '10.1.2.3', 'fc00::/7')).toBe(false);
  });

  it('cidr treats IPv4-mapped IPv6 addresses as IPv4', () => {
    expect(compare('cidr', '::ffff:10.1.2.3', ['10.0.0.0/8'])).toBe(true);
    expect(compare('cidr', '::FFFF:192.168.0.1', '192.168.0.0/16')).toBe(true);
    expect(compare('cidr', '::ffff:8.8.8.8', ['10.0.0.0/8'])).toBe(false);
  });

  it('cidr is false for invalid input', () => {
    expect(compare('cidr', 'not-an-ip', ['10.0.0.0/8'])).toBe(false);
    expect(compare('cidr', 42, ['10.0.0.0/8'])).toBe(false);
    expect(compare('cidr', null, ['10.0.0.0/8'])).toBe(false);
    expect(compare('cidr', '10.1.2.3', ['bogus'])).toBe(false);
  });
});

describe('evaluate', () => {
  const ownRecord: Condition = { attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } };
  const sameDepartment: Condition = { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } };

  it('treats no condition as true', () => {
    expect(evaluate(null, bag())).toBe(true);
    expect(evaluate(undefined, bag())).toBe(true);
  });

  it('decides resource comparisons when the resource is known', () => {
    expect(evaluate(ownRecord, bag({ id: subject.id }))).toBe(true);
    expect(evaluate(ownRecord, bag({ id: '22222222-2222-4222-8222-222222222222' }))).toBe(false);
    expect(evaluate(sameDepartment, bag({ department: 'sales' }))).toBe(true);
    expect(evaluate(sameDepartment, bag({ department: null }))).toBe(false);
  });

  it('returns a residual with refs substituted when the resource is unknown', () => {
    expect(evaluate(ownRecord, bag())).toEqual({ attr: 'resource.id', op: 'eq', value: subject.id });
    expect(evaluate({ attr: 'resource.status', op: 'in', value: ['active'] }, bag())).toEqual({
      attr: 'resource.status',
      op: 'in',
      value: ['active'],
    });
    expect(evaluate({ attr: 'resource.createdById', op: 'exists' }, bag())).toEqual({
      attr: 'resource.createdById',
      op: 'exists',
      value: undefined,
    });
  });

  it('is false when a ref is null, with or without the resource', () => {
    expect(evaluate(sameDepartment, bag(undefined, { department: null }))).toBe(false);
    expect(evaluate(sameDepartment, bag({ department: null }, { department: null }))).toBe(false);
    expect(evaluate({ attr: 'resource.department', op: 'ne', value: { ref: 'subject.department' } }, bag(undefined, { department: null }))).toBe(false);
  });

  it('throws when a resource attribute was not supplied', () => {
    expect(() => evaluate(sameDepartment, bag({ id: subject.id }))).toThrow(/"department" was not supplied/);
  });

  it('does not read inherited properties', () => {
    expect(() => evaluate({ attr: 'resource.toString', op: 'exists' }, bag({}))).toThrow();
    expect(evaluate({ attr: 'subject.constructor', op: 'exists' }, bag())).toBe(false);
  });

  it('evaluates subject and environment attributes', () => {
    expect(evaluate({ attr: 'subject.roles', op: 'contains', value: 'manager' }, bag())).toBe(true);
    expect(evaluate({ attr: 'subject.mfa', op: 'eq', value: true }, bag())).toBe(false);
    expect(evaluate({ attr: 'env.hour', op: 'gte', value: 9 }, bag())).toBe(true);
    expect(evaluate({ attr: 'env.ip', op: 'cidr', value: ['10.0.0.0/8'] }, bag())).toBe(true);
    expect(evaluate({ attr: 'env.dayOfWeek', op: 'in', value: [0, 6] }, bag())).toBe(false);
  });

  it('short-circuits all and any', () => {
    expect(evaluate({ all: [{ attr: 'subject.mfa', op: 'eq', value: true }, ownRecord] }, bag())).toBe(false);
    expect(evaluate({ any: [{ attr: 'subject.level', op: 'gt', value: 100 }, ownRecord] }, bag())).toBe(true);
  });

  it('simplifies decided children away from residuals', () => {
    expect(evaluate({ all: [{ attr: 'subject.level', op: 'gt', value: 100 }, ownRecord] }, bag())).toEqual({
      attr: 'resource.id',
      op: 'eq',
      value: subject.id,
    });
    expect(evaluate({ any: [{ attr: 'subject.mfa', op: 'eq', value: true }, ownRecord] }, bag())).toEqual({
      attr: 'resource.id',
      op: 'eq',
      value: subject.id,
    });
    expect(evaluate({ all: [ownRecord, sameDepartment] }, bag())).toEqual({
      all: [
        { attr: 'resource.id', op: 'eq', value: subject.id },
        { attr: 'resource.department', op: 'eq', value: 'sales' },
      ],
    });
    expect(evaluate({ any: [ownRecord, sameDepartment] }, bag())).toEqual({
      any: [
        { attr: 'resource.id', op: 'eq', value: subject.id },
        { attr: 'resource.department', op: 'eq', value: 'sales' },
      ],
    });
  });

  it('decides groups whose children are all decided', () => {
    expect(evaluate({ all: [{ attr: 'subject.level', op: 'gt', value: 100 }] }, bag())).toBe(true);
    expect(evaluate({ any: [{ attr: 'subject.mfa', op: 'eq', value: true }] }, bag())).toBe(false);
  });

  it('negates decided and residual results', () => {
    expect(evaluate({ not: { attr: 'subject.mfa', op: 'eq', value: true } }, bag())).toBe(true);
    expect(evaluate({ not: { attr: 'subject.level', op: 'gt', value: 100 } }, bag())).toBe(false);
    expect(evaluate({ not: ownRecord }, bag())).toEqual({ not: { attr: 'resource.id', op: 'eq', value: subject.id } });
  });

  it('agrees with the residual once the resource is known', () => {
    const condition: Condition = {
      all: [
        { attr: 'subject.roles', op: 'contains', value: 'manager' },
        { any: [ownRecord, { not: { attr: 'resource.status', op: 'in', value: ['suspended'] } }] },
      ],
    };
    const resources = [
      { id: subject.id, status: 'suspended' },
      { id: 'x', status: 'suspended' },
      { id: 'x', status: 'active' },
      { id: 'x', status: null },
    ];
    const residual = evaluate(condition, bag());
    expect(typeof residual).toBe('object');
    for (const resource of resources) {
      expect(evaluate(residual as Condition, bag(resource))).toBe(evaluate(condition, bag(resource)));
    }
  });
});
