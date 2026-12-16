import {
  assignRolesSchema,
  createUserSchema,
  listUsersQuerySchema,
  resetPasswordSchema,
  updateUserSchema,
  updateUserStatusSchema,
} from './users.schemas.js';

const ROLE_A = '11111111-1111-4111-8111-111111111111';
const ROLE_B = '22222222-2222-4222-8222-222222222222';
const STRONG = 'Correct-Horse-9';

describe('createUserSchema', () => {
  const valid = { email: '  Jane.Doe@Example.COM ', password: STRONG, firstName: ' Jane ', lastName: 'Doe' };

  it('normalizes email and names and applies defaults', () => {
    const parsed = createUserSchema.parse(valid);
    expect(parsed).toEqual({ email: 'jane.doe@example.com', password: STRONG, firstName: 'Jane', lastName: 'Doe', status: 'active' });
  });

  it('lower-cases the department and accepts null', () => {
    expect(createUserSchema.parse({ ...valid, department: ' Sales ' }).department).toBe('sales');
    expect(createUserSchema.parse({ ...valid, department: null }).department).toBeNull();
  });

  it.each([
    ['unknown keys', { ...valid, isAdmin: true }],
    ['an invalid email', { ...valid, email: 'not-an-email' }],
    ['a weak password', { ...valid, password: 'password' }],
    ['a password without a symbol', { ...valid, password: 'CorrectHorse99' }],
    ['a repeated character run', { ...valid, password: 'Aaaaa-Horse-99' }],
    ['a too long password', { ...valid, password: `Aa1!${'x'.repeat(125)}` }],
    ['an empty first name', { ...valid, firstName: '   ' }],
    ['control characters in a name', { ...valid, lastName: 'Do\u0007e' }],
    ['an invalid department', { ...valid, department: '../etc' }],
    ['the suspended status', { ...valid, status: 'suspended' }],
    ['duplicate role ids', { ...valid, roleIds: [ROLE_A, ROLE_A] }],
    ['a non-uuid role id', { ...valid, roleIds: ['admin'] }],
    ['more than 20 roles', { ...valid, roleIds: Array.from({ length: 21 }, (_, i) => `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`) }],
  ])('rejects %s', (_, input) => {
    expect(createUserSchema.safeParse(input).success).toBe(false);
  });

  it('lower-cases role ids', () => {
    expect(createUserSchema.parse({ ...valid, roleIds: [ROLE_A.toUpperCase(), ROLE_B] }).roleIds).toEqual([ROLE_A, ROLE_B]);
  });
});

describe('updateUserSchema', () => {
  it('accepts a partial update', () => {
    expect(updateUserSchema.parse({ firstName: ' Ann ' })).toEqual({ firstName: 'Ann' });
  });

  it('rejects an empty update', () => {
    expect(updateUserSchema.safeParse({}).success).toBe(false);
  });

  it('rejects fields that are not updatable', () => {
    expect(updateUserSchema.safeParse({ status: 'active' }).success).toBe(false);
    expect(updateUserSchema.safeParse({ password: STRONG }).success).toBe(false);
  });
});

describe('updateUserStatusSchema', () => {
  it.each(['active', 'suspended', 'pending'])('accepts %s', (status) => {
    expect(updateUserStatusSchema.parse({ status })).toEqual({ status });
  });

  it('rejects other statuses', () => {
    expect(updateUserStatusSchema.safeParse({ status: 'deleted' }).success).toBe(false);
  });
});

describe('assignRolesSchema', () => {
  it('accepts an empty list', () => {
    expect(assignRolesSchema.parse({ roleIds: [] })).toEqual({ roleIds: [] });
  });

  it('requires roleIds', () => {
    expect(assignRolesSchema.safeParse({}).success).toBe(false);
  });
});

describe('resetPasswordSchema', () => {
  it('validates the new password', () => {
    expect(resetPasswordSchema.safeParse({ newPassword: STRONG }).success).toBe(true);
    expect(resetPasswordSchema.safeParse({ newPassword: 'short' }).success).toBe(false);
  });
});

describe('listUsersQuerySchema', () => {
  it('applies defaults and coerces numbers', () => {
    expect(listUsersQuerySchema.parse({ page: '2' })).toEqual({ page: 2, limit: 20, sort: 'createdAt', order: 'desc' });
  });

  it('rejects unknown sort columns, unknown keys and oversize pages', () => {
    expect(listUsersQuerySchema.safeParse({ sort: 'password_hash' }).success).toBe(false);
    expect(listUsersQuerySchema.safeParse({ foo: 'bar' }).success).toBe(false);
    expect(listUsersQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(listUsersQuerySchema.safeParse({ page: '0' }).success).toBe(false);
  });

  it('trims the search term and rejects an empty one', () => {
    expect(listUsersQuerySchema.parse({ search: ' ann ' }).search).toBe('ann');
    expect(listUsersQuerySchema.safeParse({ search: '  ' }).success).toBe(false);
  });
});
