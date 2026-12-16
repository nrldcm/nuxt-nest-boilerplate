import {
  ENVIRONMENT_ATTRIBUTES,
  HTTP_METHODS,
  lookupAttribute,
  RESOURCE_ATTRIBUTES,
  RESOURCE_TYPES,
  resourceAttribute,
  SUBJECT_ATTRIBUTES,
} from './attributes.js';

describe('attribute registry', () => {
  it('maps every resource attribute to a snake_case column', () => {
    for (const type of RESOURCE_TYPES) {
      for (const [name, definition] of Object.entries(RESOURCE_ATTRIBUTES[type])) {
        expect(definition.column, `${type}.${name}`).toMatch(/^[a-z][a-z_]*$/);
      }
    }
  });

  it('uses only list types on the subject', () => {
    expect(SUBJECT_ATTRIBUTES.roles.type).toBe('string[]');
    for (const type of RESOURCE_TYPES) {
      for (const definition of Object.values(RESOURCE_ATTRIBUTES[type])) {
        expect(definition.type).not.toBe('string[]');
      }
    }
  });

  it('describes the environment', () => {
    expect(Object.keys(ENVIRONMENT_ATTRIBUTES).sort()).toEqual(['dayOfWeek', 'hour', 'ip', 'localDay', 'localHour']);
    // People think in their own time: the UTC clock stays for rules that already use it.
    expect(ENVIRONMENT_ATTRIBUTES.hour.advanced && ENVIRONMENT_ATTRIBUTES.dayOfWeek.advanced).toBe(true);
  });

  it('has a short, unique name for every built-in attribute', () => {
    for (const group of [SUBJECT_ATTRIBUTES, ENVIRONMENT_ATTRIBUTES, ...Object.values(RESOURCE_ATTRIBUTES)]) {
      const labels = Object.values(group).map((definition) => definition.label);
      for (const label of labels) expect(label).toMatch(/^[A-Z][^\n]{1,39}$/);
      expect(new Set(labels).size).toBe(labels.length);
    }
  });

  it('lists HTTP methods in upper case for the audit-logs method enum', () => {
    expect(RESOURCE_ATTRIBUTES['audit-logs'].method.enum).toBe(HTTP_METHODS);
    for (const method of HTTP_METHODS) expect(method).toBe(method.toUpperCase());
  });
});

describe('resourceAttribute', () => {
  it('returns own attributes only', () => {
    expect(resourceAttribute('users', 'email')?.column).toBe('email');
    expect(resourceAttribute('users', 'constructor')).toBeUndefined();
    expect(resourceAttribute('users', 'toString')).toBeUndefined();
    expect(resourceAttribute('users', 'nope')).toBeUndefined();
  });
});

describe('lookupAttribute', () => {
  it('resolves subject and environment attributes regardless of resource types', () => {
    expect(lookupAttribute('subject.id', [])?.type).toBe('uuid');
    expect(lookupAttribute('subject.roles', [])?.type).toBe('string[]');
    expect(lookupAttribute('env.ip', [])?.type).toBe('ip');
    expect(lookupAttribute('env.hour', ['users'])?.type).toBe('number');
  });

  it('needs at least one resource type for resource attributes', () => {
    expect(lookupAttribute('resource.id', [])).toBeUndefined();
    expect(lookupAttribute('resource.id', ['users'])?.type).toBe('uuid');
  });

  it('requires the attribute on every resource type with the same type', () => {
    expect(lookupAttribute('resource.id', ['users', 'roles', 'policies'])?.type).toBe('uuid');
    expect(lookupAttribute('resource.isSystem', ['roles', 'policies'])?.type).toBe('boolean');
    expect(lookupAttribute('resource.department', ['users', 'roles'])).toBeUndefined();
  });

  it.each([
    'subject',
    '.id',
    'subject.',
    'other.id',
    'subject.toString',
    'subject.__proto__',
    'env.constructor',
    'resource.hasOwnProperty',
  ])('rejects %j', (path) => {
    expect(lookupAttribute(path, ['users'])).toBeUndefined();
  });
});
