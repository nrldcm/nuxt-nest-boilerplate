import { conditionSchema, isComparison, isRef, parseCidrs, validateCondition, type Condition } from './condition.js';

const USER_ID = '6f1c2a4e-8b9d-4c3e-a1f2-0d9e8c7b6a51';

function errorsFor(condition: Condition, types: Parameters<typeof validateCondition>[1] = ['users']) {
  return validateCondition(condition, types);
}

describe('conditionSchema', () => {
  it('accepts nested expressions', () => {
    const condition = {
      all: [
        { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } },
        { any: [{ attr: 'env.hour', op: 'gte', value: 9 }, { not: { attr: 'resource.status', op: 'in', value: ['suspended'] } }] },
        { attr: 'resource.createdById', op: 'exists' },
      ],
    };
    expect(conditionSchema.parse(condition)).toEqual(condition);
  });

  it.each([
    ['an empty all', { all: [] }],
    ['an empty any', { any: [] }],
    ['an unknown operator', { attr: 'resource.id', op: 'like', value: 'x' }],
    ['extra keys on a comparison', { attr: 'resource.id', op: 'eq', value: 'x', extra: 1 }],
    ['extra keys on a group', { all: [{ attr: 'resource.id', op: 'exists' }], any: [] }],
    ['extra keys on a ref', { attr: 'resource.id', op: 'eq', value: { ref: 'subject.id', x: 1 } }],
    ['a value that is too long', { attr: 'resource.email', op: 'eq', value: 'x'.repeat(257) }],
    ['a list that is too long', { attr: 'resource.email', op: 'in', value: Array.from({ length: 101 }, (_, i) => `a${i}`) }],
    ['a non-finite number', { attr: 'env.hour', op: 'gt', value: Number.POSITIVE_INFINITY }],
    ['null values', { attr: 'resource.id', op: 'eq', value: null }],
    ['nested objects in lists', { attr: 'resource.id', op: 'in', value: [{ ref: 'subject.id' }] }],
    ['more than 20 children', { all: Array.from({ length: 21 }, () => ({ attr: 'resource.id', op: 'exists' })) }],
    ['a plain string', 'resource.id = 1'],
  ])('rejects %s', (_label, value) => {
    expect(conditionSchema.safeParse(value).success).toBe(false);
  });
});

describe('isComparison / isRef', () => {
  it('tells comparisons from groups', () => {
    expect(isComparison({ attr: 'resource.id', op: 'exists' })).toBe(true);
    expect(isComparison({ all: [{ attr: 'resource.id', op: 'exists' }] })).toBe(false);
    expect(isComparison({ not: { attr: 'resource.id', op: 'exists' } })).toBe(false);
  });

  it('tells refs from literals', () => {
    expect(isRef({ ref: 'subject.id' })).toBe(true);
    expect(isRef('subject.id')).toBe(false);
    expect(isRef(['a'])).toBe(false);
    expect(isRef(1)).toBe(false);
    expect(isRef(undefined)).toBe(false);
  });
});

describe('parseCidrs', () => {
  it('parses IPv4 and IPv6 blocks', () => {
    const blocks = parseCidrs(['10.0.0.0/8', 'fc00::/7']);
    expect(blocks?.check('10.20.30.40', 'ipv4')).toBe(true);
    expect(blocks?.check('11.0.0.1', 'ipv4')).toBe(false);
    expect(blocks?.check('fd12::1', 'ipv6')).toBe(true);
    expect(blocks?.check('2001:db8::1', 'ipv6')).toBe(false);
  });

  it('accepts a single block', () => {
    expect(parseCidrs('192.168.1.0/24')?.check('192.168.1.77', 'ipv4')).toBe(true);
  });

  it('accepts /0 and host prefixes', () => {
    expect(parseCidrs('0.0.0.0/0')?.check('8.8.8.8', 'ipv4')).toBe(true);
    expect(parseCidrs('8.8.8.8/32')?.check('8.8.8.8', 'ipv4')).toBe(true);
    expect(parseCidrs('::1/128')?.check('::1', 'ipv6')).toBe(true);
  });

  it.each([
    ['a block without prefix', '10.0.0.0'],
    ['an IPv4 prefix over 32', '10.0.0.0/33'],
    ['an IPv6 prefix over 128', '::/129'],
    ['a negative prefix', '10.0.0.0/-1'],
    ['a fractional prefix', '10.0.0.0/8.5'],
    ['a host name', 'example.com/8'],
    ['an empty list', []],
    ['a number', 10],
    ['nothing', undefined],
    ['one bad entry among good ones', ['10.0.0.0/8', 'nope']],
  ])('rejects %s', (_label, value) => {
    expect(parseCidrs(value as never)).toBeNull();
  });
});

describe('validateCondition', () => {
  it('accepts the built-in examples', () => {
    expect(errorsFor({ attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } })).toEqual([]);
    expect(errorsFor({ attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } })).toEqual([]);
    expect(errorsFor({ attr: 'resource.level', op: 'lt', value: { ref: 'subject.level' } }, ['roles'])).toEqual([]);
    expect(errorsFor({ attr: 'resource.isSystem', op: 'eq', value: true }, ['roles', 'policies'])).toEqual([]);
    expect(
      errorsFor({ not: { attr: 'env.ip', op: 'cidr', value: ['10.0.0.0/8', '::1/128'] } }, ['users']),
    ).toEqual([]);
    expect(
      errorsFor({ any: [{ attr: 'env.dayOfWeek', op: 'in', value: [0, 6] }, { attr: 'env.hour', op: 'lt', value: 1 }] }),
    ).toEqual([]);
  });

  describe('attributes', () => {
    it('rejects unknown attributes with the path of the node', () => {
      expect(errorsFor({ all: [{ attr: 'resource.id', op: 'exists' }, { attr: 'resource.nope', op: 'exists' }] })).toEqual([
        'condition.all[1]: unknown attribute "resource.nope" for users',
      ]);
    });

    it('rejects resource attributes when the action has no resource type', () => {
      expect(errorsFor({ attr: 'resource.id', op: 'exists' }, [])).toEqual([
        'condition: unknown attribute "resource.id" for this action',
      ]);
    });

    it('rejects resource attributes missing from one of the resource types', () => {
      expect(errorsFor({ attr: 'resource.department', op: 'exists' }, ['users', 'roles'])).toHaveLength(1);
    });
  });

  describe('values', () => {
    it('requires no value for exists and a value for everything else', () => {
      expect(errorsFor({ attr: 'resource.id', op: 'exists' })).toEqual([]);
      expect(errorsFor({ attr: 'resource.id', op: 'exists', value: 'x' })).toEqual(['condition: "exists" takes no value']);
      expect(errorsFor({ attr: 'resource.id', op: 'eq' })).toEqual(['condition: "eq" needs a value']);
    });

    it('only allows refs to subject and env attributes', () => {
      expect(errorsFor({ attr: 'resource.id', op: 'eq', value: { ref: 'resource.createdById' } })).toEqual([
        'condition: a ref must point to subject.* or env.*',
      ]);
      expect(errorsFor({ attr: 'resource.id', op: 'eq', value: { ref: 'subject.nope' } })).toEqual([
        'condition: unknown attribute "subject.nope"',
      ]);
    });
  });

  describe('eq / ne', () => {
    it.each(['eq', 'ne'] as const)('%s rejects list attributes', (op) => {
      expect(errorsFor({ attr: 'subject.roles', op, value: 'admin' })).toEqual([
        `condition: subject.roles ${op} cannot compare a list; use contains`,
      ]);
    });

    it('requires refs of the same type', () => {
      expect(errorsFor({ attr: 'resource.id', op: 'eq', value: { ref: 'subject.level' } })).toEqual([
        'condition: resource.id eq cannot compare uuid with number',
      ]);
    });

    it('rejects lists', () => {
      expect(errorsFor({ attr: 'resource.email', op: 'eq', value: ['a@b.c'] })).toEqual([
        'condition: resource.email eq expects a single value',
      ]);
    });

    it('checks uuids', () => {
      expect(errorsFor({ attr: 'resource.id', op: 'eq', value: USER_ID })).toEqual([]);
      expect(errorsFor({ attr: 'resource.id', op: 'eq', value: USER_ID.toUpperCase() })).toEqual([
        'condition: resource.id eq expects a lower-case UUID',
      ]);
      expect(errorsFor({ attr: 'resource.id', op: 'eq', value: 'not-a-uuid' })).toHaveLength(1);
    });

    it('checks enums by membership', () => {
      expect(errorsFor({ attr: 'resource.status', op: 'eq', value: 'active' })).toEqual([]);
      expect(errorsFor({ attr: 'resource.status', op: 'eq', value: 'deleted' })).toEqual([
        'condition: resource.status eq expects one of active, suspended, pending',
      ]);
      expect(errorsFor({ attr: 'resource.method', op: 'eq', value: 'GET' }, ['audit-logs'])).toEqual([]);
      expect(errorsFor({ attr: 'resource.method', op: 'eq', value: 'get' }, ['audit-logs'])).toHaveLength(1);
    });

    it('requires trimmed lower-case plain strings so SQL and memory agree', () => {
      expect(errorsFor({ attr: 'resource.department', op: 'eq', value: 'sales' })).toEqual([]);
      expect(errorsFor({ attr: 'resource.department', op: 'eq', value: 'Sales' })).toEqual([
        'condition: resource.department eq expects a trimmed lower-case string',
      ]);
      expect(errorsFor({ attr: 'resource.department', op: 'eq', value: ' sales' })).toHaveLength(1);
    });

    it('checks numbers, booleans and ips', () => {
      expect(errorsFor({ attr: 'resource.level', op: 'eq', value: '5' }, ['roles'])).toEqual([
        'condition: resource.level eq expects a number',
      ]);
      expect(errorsFor({ attr: 'resource.isSystem', op: 'eq', value: 'true' }, ['roles'])).toEqual([
        'condition: resource.isSystem eq expects a boolean',
      ]);
      expect(errorsFor({ attr: 'resource.email', op: 'eq', value: 1 })).toEqual(['condition: resource.email eq expects a string']);
      expect(errorsFor({ attr: 'env.ip', op: 'eq', value: '10.0.0.1' })).toEqual([]);
      expect(errorsFor({ attr: 'env.ip', op: 'eq', value: 'localhost' })).toEqual(['condition: env.ip eq expects an IP address']);
    });
  });

  describe('in / nin', () => {
    it.each(['in', 'nin'] as const)('%s needs a non-empty list of matching values', (op) => {
      expect(errorsFor({ attr: 'resource.status', op, value: ['active', 'pending'] })).toEqual([]);
      expect(errorsFor({ attr: 'resource.status', op, value: [] })).toEqual([
        `condition: resource.status ${op} expects a non-empty list`,
      ]);
      expect(errorsFor({ attr: 'resource.status', op, value: 'active' })).toHaveLength(1);
      expect(errorsFor({ attr: 'resource.status', op, value: ['active', 'gone'] })).toHaveLength(1);
    });

    it('rejects list attributes on the left', () => {
      expect(errorsFor({ attr: 'subject.roles', op: 'in', value: ['admin'] })).toEqual([
        'condition: subject.roles in cannot test a list; use contains',
      ]);
    });

    it('accepts a string-list ref for a string attribute only', () => {
      expect(errorsFor({ attr: 'resource.department', op: 'in', value: { ref: 'subject.roles' } })).toEqual([]);
      expect(errorsFor({ attr: 'resource.department', op: 'in', value: { ref: 'subject.department' } })).toEqual([
        'condition: resource.department in ref must be a string list',
      ]);
      expect(errorsFor({ attr: 'resource.id', op: 'in', value: { ref: 'subject.roles' } })).toHaveLength(1);
    });
  });

  describe('gt / gte / lt / lte', () => {
    it.each(['gt', 'gte', 'lt', 'lte'] as const)('%s needs numbers on both sides', (op) => {
      expect(errorsFor({ attr: 'resource.level', op, value: 5 }, ['roles'])).toEqual([]);
      expect(errorsFor({ attr: 'resource.level', op, value: { ref: 'subject.level' } }, ['roles'])).toEqual([]);
      expect(errorsFor({ attr: 'resource.level', op, value: '5' }, ['roles'])).toEqual([
        `condition: resource.level ${op} expects a number`,
      ]);
      expect(errorsFor({ attr: 'resource.level', op, value: { ref: 'subject.id' } }, ['roles'])).toEqual([
        `condition: resource.level ${op} ref must be a number`,
      ]);
      expect(errorsFor({ attr: 'resource.name', op, value: 5 }, ['roles'])).toEqual([
        `condition: resource.name ${op} needs a number attribute`,
      ]);
    });
  });

  describe('contains', () => {
    it('needs a list attribute and a lower-case string', () => {
      expect(errorsFor({ attr: 'subject.roles', op: 'contains', value: 'admin' })).toEqual([]);
      expect(errorsFor({ attr: 'subject.roles', op: 'contains', value: { ref: 'subject.department' } })).toEqual([]);
      expect(errorsFor({ attr: 'subject.roles', op: 'contains', value: 'Admin' })).toEqual([
        'condition: subject.roles contains expects a trimmed lower-case string',
      ]);
      expect(errorsFor({ attr: 'subject.roles', op: 'contains', value: ['admin'] })).toEqual([
        'condition: subject.roles contains expects a single value',
      ]);
      expect(errorsFor({ attr: 'subject.roles', op: 'contains', value: { ref: 'subject.level' } })).toEqual([
        'condition: subject.roles contains ref must be a string',
      ]);
      expect(errorsFor({ attr: 'resource.email', op: 'contains', value: 'x' })).toEqual([
        'condition: resource.email contains needs a list attribute',
      ]);
    });
  });

  describe('cidr', () => {
    it('needs an ip attribute and CIDR literals', () => {
      expect(errorsFor({ attr: 'env.ip', op: 'cidr', value: '10.0.0.0/8' })).toEqual([]);
      expect(errorsFor({ attr: 'env.ip', op: 'cidr', value: ['10.0.0.0/8', 'fc00::/7'] })).toEqual([]);
      expect(errorsFor({ attr: 'env.ip', op: 'cidr', value: '10.0.0.0' })).toEqual([
        'condition: env.ip cidr expects CIDR blocks such as "10.0.0.0/8"',
      ]);
      expect(errorsFor({ attr: 'env.ip', op: 'cidr', value: { ref: 'env.ip' } })).toEqual([
        'condition: env.ip cidr takes CIDR literals only',
      ]);
      expect(errorsFor({ attr: 'resource.email', op: 'cidr', value: '10.0.0.0/8' })).toEqual([
        'condition: resource.email cidr needs an ip attribute',
      ]);
    });
  });

  describe('limits', () => {
    const leaf: Condition = { attr: 'resource.id', op: 'exists' };
    const nest = (levels: number): Condition => (levels === 0 ? leaf : { not: nest(levels - 1) });

    it('allows 6 levels of nesting and rejects 7', () => {
      expect(errorsFor(nest(6))).toEqual([]);
      expect(errorsFor(nest(7))).toEqual(['condition.not.not.not.not.not.not.not: nested deeper than 6 levels']);
    });

    it('rejects more than 64 nodes', () => {
      const wide: Condition = { any: Array.from({ length: 4 }, () => ({ all: Array.from({ length: 20 }, () => leaf) })) };
      expect(errorsFor(wide)).toContain('condition has more than 64 nodes');
    });

    it('accepts exactly 64 nodes', () => {
      const children: Condition[] = [
        { all: Array.from({ length: 20 }, () => leaf) },
        { all: Array.from({ length: 20 }, () => leaf) },
        { all: Array.from({ length: 20 }, () => leaf) },
      ];
      expect(errorsFor({ any: children })).toEqual([]);
    });

    it('collects every error', () => {
      expect(
        errorsFor({
          all: [
            { attr: 'resource.nope', op: 'exists' },
            { attr: 'resource.status', op: 'eq', value: 'gone' },
          ],
        }),
      ).toHaveLength(2);
    });
  });
});
