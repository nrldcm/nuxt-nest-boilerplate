import { createRoleSchema, grantSchema, replaceGrantsSchema, updateRoleSchema } from './roles.schemas.js';

describe('grantSchema', () => {
  it('accepts concrete, resource wildcard and global codes', () => {
    for (const permission of ['users:read', 'users:*', '*', 'audit-logs:read', 'audit-trail:*']) {
      expect(grantSchema.safeParse({ permission }).success).toBe(true);
    }
  });

  it('rejects unknown codes and unknown keys', () => {
    expect(grantSchema.safeParse({ permission: 'users:fly' }).success).toBe(false);
    expect(grantSchema.safeParse({ permission: 'USERS:READ' }).success).toBe(false);
    expect(grantSchema.safeParse({ permission: 'users:read', extra: 1 }).success).toBe(false);
  });

  it('accepts a condition and fields', () => {
    const parsed = grantSchema.parse({
      permission: 'users:update',
      condition: { attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } },
      fields: ['firstName'],
    });
    expect(parsed.fields).toEqual(['firstName']);
  });

  it('rejects malformed conditions and empty field lists', () => {
    expect(grantSchema.safeParse({ permission: 'users:read', condition: { attr: 'resource.id', op: 'like', value: 'x' } }).success).toBe(false);
    expect(grantSchema.safeParse({ permission: 'users:update', fields: [] }).success).toBe(false);
  });
});

describe('createRoleSchema', () => {
  it('normalizes the name and defaults grants', () => {
    expect(createRoleSchema.parse({ name: ' Support_Team ', level: 150 })).toEqual({ name: 'support_team', level: 150, grants: [] });
  });

  it.each([
    ['a level of 0', { name: 'x1', level: 0 }],
    ['a level of 1000', { name: 'x1', level: 1000 }],
    ['a fractional level', { name: 'x1', level: 1.5 }],
    ['a numeric string level', { name: 'x1', level: '10' }],
    ['a name starting with a digit', { name: '1abc', level: 10 }],
    ['a name with spaces', { name: 'a b', level: 10 }],
    ['a one-letter name', { name: 'a', level: 10 }],
    ['unknown keys', { name: 'abc', level: 10, isSystem: true }],
    ['duplicate permissions', { name: 'abc', level: 10, grants: [{ permission: 'users:read' }, { permission: 'users:read' }] }],
    ['a control character in the description', { name: 'abc', level: 10, description: 'a\u0000b' }],
  ])('rejects %s', (_, input) => {
    expect(createRoleSchema.safeParse(input).success).toBe(false);
  });

  it('allows line breaks in the description', () => {
    expect(createRoleSchema.safeParse({ name: 'abc', level: 10, description: 'line one\nline two' }).success).toBe(true);
  });
});

describe('updateRoleSchema', () => {
  it('requires at least one field', () => {
    expect(updateRoleSchema.safeParse({}).success).toBe(false);
    expect(updateRoleSchema.parse({ description: null })).toEqual({ description: null });
  });

  it('cannot rename a role or change isSystem', () => {
    expect(updateRoleSchema.safeParse({ name: 'other' }).success).toBe(false);
    expect(updateRoleSchema.safeParse({ isSystem: false }).success).toBe(false);
  });
});

describe('replaceGrantsSchema', () => {
  it('requires the grants list', () => {
    expect(replaceGrantsSchema.safeParse({}).success).toBe(false);
    expect(replaceGrantsSchema.parse({ grants: [] })).toEqual({ grants: [] });
  });
});
