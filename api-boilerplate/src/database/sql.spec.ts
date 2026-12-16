import { escapeLike } from './sql.js';

describe('escapeLike', () => {
  it.each([
    ['plain', 'plain'],
    ['100%', '100!%'],
    ['a_b', 'a!_b'],
    ['[abc]', '![abc]'],
    ['wow!', 'wow!!'],
    ['!%_[', '!!!%!_!['],
    ["o'brien", "o'brien"],
  ])('escapes %j as %j', (input, expected) => {
    expect(escapeLike(input)).toBe(expected);
  });

  it('produces a pattern that matches the input literally', () => {
    const toRegExp = (pattern: string) =>
      new RegExp(
        `^${pattern.replace(/!(.)|%|_|[.*+?^${}()|[\]\\]/g, (match, escaped: string | undefined) => {
          if (escaped !== undefined) return escaped.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (match === '%') return '.*';
          if (match === '_') return '.';
          return `\\${match}`;
        })}$`,
      );
    for (const value of ['50%_off', 'a!b', '[x]', 'under_score']) {
      expect(toRegExp(escapeLike(value)).test(value)).toBe(true);
      expect(toRegExp(escapeLike(value)).test(`${value}x`)).toBe(false);
    }
    expect(toRegExp(escapeLike('a_c')).test('abc')).toBe(false);
    expect(toRegExp(escapeLike('a%c')).test('abbbc')).toBe(false);
  });
});
