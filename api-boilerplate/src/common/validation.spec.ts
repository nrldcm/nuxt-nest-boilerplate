import {
  departmentSchema,
  descriptionSchema,
  emailSchema,
  isoDate,
  passwordContainsIdentity,
  passwordSchema,
  personNameSchema,
  slugSchema,
} from './validation.js';

const messages = (result: { success: boolean; error?: { issues: { message: string }[] } }) =>
  result.error?.issues.map((i) => i.message) ?? [];

describe('emailSchema', () => {
  it('trims and lower-cases', () => {
    expect(emailSchema.parse('  Alice.Smith@Example.COM ')).toBe('alice.smith@example.com');
  });

  it.each(['', 'alice', 'alice@', '@example.com', 'alice@@example.com', 'a b@example.com'])('rejects %j', (value) => {
    expect(emailSchema.safeParse(value).success).toBe(false);
  });

  it('rejects addresses longer than 320 characters', () => {
    expect(emailSchema.safeParse(`${'a'.repeat(64)}@${'b'.repeat(260)}.com`).success).toBe(false);
  });
});

describe('personNameSchema', () => {
  it('trims', () => {
    expect(personNameSchema.parse('  Ana  ')).toBe('Ana');
  });

  it('accepts unicode names', () => {
    expect(personNameSchema.parse('José Ñiño-Dela Cruz')).toBe('José Ñiño-Dela Cruz');
  });

  it.each(['', '   ', 'a'.repeat(101)])('rejects %j', (value) => {
    expect(personNameSchema.safeParse(value).success).toBe(false);
  });

  it.each(['Ana\u0000', 'Ana\nBob', 'Ana\tBob', 'Ana\u007f', 'Ana\u001b[31m'])('rejects control characters in %j', (value) => {
    const result = personNameSchema.safeParse(value);
    expect(result.success).toBe(false);
    expect(messages(result)).toContain('must not contain control characters');
  });
});

describe('departmentSchema', () => {
  it('normalizes to lower case', () => {
    expect(departmentSchema.parse(' Finance ')).toBe('finance');
  });

  it.each(['finance', 'rnd', 'sales-east', 'ops_2', 'it.support', 'customer care'])('accepts %j', (value) => {
    expect(departmentSchema.safeParse(value).success).toBe(true);
  });

  it.each(['', '-sales', '.it', 'sales/east', "o'brien", 'sales%', 'a'.repeat(101)])('rejects %j', (value) => {
    expect(departmentSchema.safeParse(value).success).toBe(false);
  });
});

describe('slugSchema', () => {
  const slug = slugSchema(10);

  it('normalizes to lower case', () => {
    expect(slug.parse(' Editor ')).toBe('editor');
  });

  it.each(['ab', 'editor_2', 'team-lead'])('accepts %j', (value) => {
    expect(slug.safeParse(value).success).toBe(true);
  });

  it.each(['a', '2fast', '_lead', 'team lead', 'abcdefghijk', 'drop;table'])('rejects %j', (value) => {
    expect(slug.safeParse(value).success).toBe(false);
  });
});

describe('descriptionSchema', () => {
  const description = descriptionSchema(20);

  it('allows tabs and newlines', () => {
    expect(description.parse('line one\n\tline two')).toBe('line one\n\tline two');
  });

  it('allows an empty string', () => {
    expect(description.parse('   ')).toBe('');
  });

  it.each(['bell\u0007', 'nul\u0000', 'esc\u001b', 'del\u007f'])('rejects control characters in %j', (value) => {
    expect(description.safeParse(value).success).toBe(false);
  });

  it('enforces the maximum length after trimming', () => {
    expect(description.safeParse(` ${'a'.repeat(20)} `).success).toBe(true);
    expect(description.safeParse('a'.repeat(21)).success).toBe(false);
  });
});

describe('passwordSchema', () => {
  it('accepts a strong password', () => {
    expect(passwordSchema.safeParse('Correct-Horse-9').success).toBe(true);
  });

  it('enforces the length bounds', () => {
    expect(messages(passwordSchema.safeParse('Ab1!Ab1!Ab1'))).toContain('must be at least 12 characters');
    expect(passwordSchema.safeParse(`Ab1!${'xy'.repeat(62)}`).success).toBe(true);
    expect(messages(passwordSchema.safeParse(`Ab1!${'xy'.repeat(63)}`))).toContain('must be at most 128 characters');
  });

  it('lists every missing character class', () => {
    expect(messages(passwordSchema.safeParse('abcdefghijkl'))).toContain(
      'must contain an upper-case letter, a digit, a symbol',
    );
    expect(messages(passwordSchema.safeParse('ABCDEFGHIJK1!'))).toContain('must contain a lower-case letter');
    expect(messages(passwordSchema.safeParse('Abcdefghijk!'))).toContain('must contain a digit');
    expect(messages(passwordSchema.safeParse('Abcdefghijk1'))).toContain('must contain a symbol');
  });

  it('counts unicode and spaces as symbols', () => {
    expect(passwordSchema.safeParse('Abcdefghij1 ').success).toBe(true);
    expect(passwordSchema.safeParse('Abcdefghij1é').success).toBe(true);
  });

  it('rejects a character repeated four times in a row', () => {
    expect(messages(passwordSchema.safeParse('Abcd1111efg!'))).toContain('must not repeat a character 4 times in a row');
    expect(passwordSchema.safeParse('Abcd111efg1!').success).toBe(true);
  });
});

describe('passwordContainsIdentity', () => {
  it('detects the email local part, case-insensitively', () => {
    expect(passwordContainsIdentity('xxJSMITHxx-2026!', 'jsmith@example.com')).toBe(true);
  });

  it('detects first or last names', () => {
    expect(passwordContainsIdentity('Maria-Clara-2026!', 'x@example.com', 'Maria', 'Santos')).toBe(true);
    expect(passwordContainsIdentity('I-love-santos-1!', 'x@example.com', 'Maria', 'Santos')).toBe(true);
  });

  it('ignores parts shorter than four characters', () => {
    expect(passwordContainsIdentity('Bo-Li-Joe-2026!', 'bo@example.com', 'Li', 'Joe')).toBe(false);
  });

  it('does not flag unrelated passwords', () => {
    expect(passwordContainsIdentity('Correct-Horse-9', 'alice@example.com', 'Alice', 'Reyes')).toBe(false);
  });

  it('ignores the email domain', () => {
    expect(passwordContainsIdentity('Example-Pass-1!', 'bob1@example.com')).toBe(false);
  });
});

describe('isoDate', () => {
  it('accepts UTC ISO timestamps only', () => {
    expect(isoDate.safeParse('2026-01-02T03:04:05.678Z').success).toBe(true);
    expect(isoDate.safeParse('2026-01-02').success).toBe(false);
    expect(isoDate.safeParse('2026-01-02T03:04:05+08:00').success).toBe(false);
  });
});
