import { createPolicySchema, listPoliciesQuerySchema, simulateSchema, updatePolicySchema } from './policies.schemas.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';

describe('createPolicySchema', () => {
  const valid = { name: 'block-deletes', effect: 'deny', actions: ['users:delete'] };

  it('applies defaults and normalizes the name', () => {
    expect(createPolicySchema.parse({ ...valid, name: ' Block-Deletes ' })).toEqual({ ...valid, enabled: true });
  });

  it.each([
    ['an unknown effect', { ...valid, effect: 'audit' }],
    ['an empty action list', { ...valid, actions: [] }],
    ['an unknown action', { ...valid, actions: ['users:explode'] }],
    ['duplicate actions', { ...valid, actions: ['users:delete', 'users:delete'] }],
    ['unknown keys', { ...valid, isSystem: true }],
    ['a malformed condition', { ...valid, condition: { all: 'nope' } }],
    ['an empty fields list', { ...valid, fields: [] }],
    ['a string enabled flag', { ...valid, enabled: 'true' }],
  ])('rejects %s', (_, input) => {
    expect(createPolicySchema.safeParse(input).success).toBe(false);
  });

  it('accepts wildcard actions and nested conditions', () => {
    const parsed = createPolicySchema.parse({
      ...valid,
      actions: ['users:*'],
      condition: { any: [{ not: { attr: 'env.ip', op: 'cidr', value: ['10.0.0.0/8'] } }, { attr: 'env.hour', op: 'gte', value: 22 }] },
    });
    expect(parsed.actions).toEqual(['users:*']);
  });
});

describe('updatePolicySchema', () => {
  it('requires at least one field and forbids renaming', () => {
    expect(updatePolicySchema.safeParse({}).success).toBe(false);
    expect(updatePolicySchema.safeParse({ name: 'x' }).success).toBe(false);
    expect(updatePolicySchema.parse({ enabled: false })).toEqual({ enabled: false });
  });

  it('allows clearing the condition and fields', () => {
    expect(updatePolicySchema.parse({ condition: null, fields: null })).toEqual({ condition: null, fields: null });
  });
});

describe('listPoliciesQuerySchema', () => {
  it('parses boolean strings', () => {
    expect(listPoliciesQuerySchema.parse({ enabled: 'true' }).enabled).toBe(true);
    expect(listPoliciesQuerySchema.parse({ enabled: 'false' }).enabled).toBe(false);
    expect(listPoliciesQuerySchema.safeParse({ enabled: 'maybe' }).success).toBe(false);
  });
});

describe('simulateSchema', () => {
  it('accepts a minimal request', () => {
    expect(simulateSchema.parse({ userId: USER_ID.toUpperCase(), action: 'users:read' })).toEqual({ userId: USER_ID, action: 'users:read' });
  });

  it('rejects wildcard actions', () => {
    expect(simulateSchema.safeParse({ userId: USER_ID, action: 'users:*' }).success).toBe(false);
  });

  it('rejects resourceId together with resource', () => {
    expect(simulateSchema.safeParse({ userId: USER_ID, action: 'users:read', resourceId: USER_ID, resource: { status: 'active' } }).success).toBe(false);
  });

  it('validates the environment', () => {
    expect(simulateSchema.safeParse({ userId: USER_ID, action: 'users:read', environment: { ip: '10.0.0.1', hour: 23, dayOfWeek: 6 } }).success).toBe(true);
    expect(simulateSchema.safeParse({ userId: USER_ID, action: 'users:read', environment: { ip: '::1' } }).success).toBe(true);
    expect(simulateSchema.safeParse({ userId: USER_ID, action: 'users:read', environment: { ip: 'localhost' } }).success).toBe(false);
    expect(simulateSchema.safeParse({ userId: USER_ID, action: 'users:read', environment: { hour: 24 } }).success).toBe(false);
    expect(simulateSchema.safeParse({ userId: USER_ID, action: 'users:read', environment: { dayOfWeek: 7 } }).success).toBe(false);
    expect(simulateSchema.safeParse({ userId: USER_ID, action: 'users:read', environment: { mfa: true } }).success).toBe(false);
  });

  it('rejects nested resource attribute values', () => {
    expect(simulateSchema.safeParse({ userId: USER_ID, action: 'users:read', resource: { department: { a: 1 } } }).success).toBe(false);
  });
});
