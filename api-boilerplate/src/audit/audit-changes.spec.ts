import { change, diffFields, flattenDiff, personLabel, plainValue, sanitizeChanges } from './audit-changes.js';

describe('plainValue', () => {
  it('turns values into plain ones', () => {
    expect(plainValue(undefined)).toBeNull();
    expect(plainValue(new Date('2026-12-01T10:00:00Z'))).toBe('2026-12-01T10:00:00.000Z');
    expect(plainValue(['a', 2, { x: 1 }])).toEqual(['a', 2, '{"x":1}']);
    expect(plainValue({ x: 1 })).toBe('{"x":1}');
  });

  it('bounds long text and long lists', () => {
    expect(String(plainValue('x'.repeat(1000))).length).toBe(300);
    expect(plainValue(Array.from({ length: 80 }, (_, i) => i))).toHaveLength(50);
  });
});

describe('diffFields', () => {
  it('returns only the fields that changed, with before and after', () => {
    const before = { firstName: 'Maria', department: 'Sales', status: 'active' };
    const after = { firstName: 'Maria', department: 'Marketing', status: 'suspended' };
    expect(diffFields(before, after)).toEqual({ department: { from: 'Sales', to: 'Marketing' }, status: { from: 'active', to: 'suspended' } });
  });

  it('reads a missing value as empty and never stores a whole record', () => {
    expect(diffFields({ department: null }, { department: 'Sales' }, ['department'])).toEqual({ department: { from: null, to: 'Sales' } });
    expect(diffFields({ a: 1, b: 2 }, { a: 1, b: 3 }, ['b'])).toEqual({ b: { from: 2, to: 3 } });
  });

  it('ignores a list that only changed its order', () => {
    expect(diffFields({ roles: ['admin', 'user'] }, { roles: ['user', 'admin'] })).toEqual({});
    expect(diffFields({ roles: ['user'] }, { roles: ['user', 'admin'] })).toEqual({ roles: { from: ['user'], to: ['user', 'admin'] } });
  });

  it('keeps no values for a secret field', () => {
    expect(diffFields({ passwordHash: 'a' }, { passwordHash: 'b' })).toEqual({ passwordHash: { from: '[REDACTED]', to: '[REDACTED]' } });
    expect(diffFields({ passwordHash: 'a' }, { passwordHash: 'a' })).toEqual({});
  });
});

describe('sanitizeChanges', () => {
  it('redacts secrets, bounds values and drops empty sets', () => {
    expect(sanitizeChanges(undefined)).toBeUndefined();
    expect(sanitizeChanges({})).toBeUndefined();
    expect(sanitizeChanges({ clientSecret: change('a', 'b'), name: change('A', 'B') })).toEqual({
      clientSecret: { from: '[REDACTED]', to: '[REDACTED]' },
      name: { from: 'A', to: 'B' },
    });
  });

  it('leaves out fields that did not change, but keeps a changed secret', () => {
    expect(sanitizeChanges({ department: change(null, null), roles: change(['b', 'a'], ['a', 'b']), status: change(null, 'active') })).toEqual({ status: { from: null, to: 'active' } });
    expect(sanitizeChanges({ department: change(null, null) })).toBeUndefined();
    expect(sanitizeChanges({ clientSecret: change('same', 'same') })).toEqual({ clientSecret: { from: '[REDACTED]', to: '[REDACTED]' } });
  });
});

describe('flattenDiff', () => {
  it('lists every changed leaf by its path', () => {
    const before = { enabled: true, contexts: { login: { required: false, allowedMethods: ['sms'] } } };
    const after = { enabled: true, contexts: { login: { required: true, allowedMethods: ['sms'] } } };
    expect(flattenDiff(before, after, 'mfa')).toEqual({ 'mfa.contexts.login.required': { from: false, to: true } });
  });
});

describe('personLabel', () => {
  it('names a person with their email', () => {
    expect(personLabel({ firstName: 'Maria', lastName: 'Santos', email: 'maria@example.com' })).toBe('Maria Santos (maria@example.com)');
    expect(personLabel({ email: 'maria@example.com' })).toBe('maria@example.com');
  });
});
