import { plainText } from './plain-text.js';

describe('plainText', () => {
  it('keeps a normal sentence', () => {
    expect(plainText('You received ₱1,500.00 from Juan', 100)).toBe('You received ₱1,500.00 from Juan');
  });
  it('makes one line without control characters or markup', () => {
    expect(plainText('a\nb\u0000c <b>d</b>', 100)).toBe('a b c bd/b');
  });
  it('drops invisible characters and the ones that reverse the reading direction', () => {
    expect(plainText('Send \u202e001 to \u200bJuan', 100)).toBe('Send 001 to Juan');
    expect(plainText('Pay evil\u200b.example now', 100)).toBe('Pay now');
  });
  it('drops words that are addresses, including a bare domain with a path', () => {
    expect(plainText('see https://x.example/a and evil.com/pay or www.x.io now', 100)).toBe('see and or now');
    expect(plainText('mail me: a@b.co', 100)).toBe('mail me: a@b.co');
  });
  it('cuts at the limit and gives null for nothing', () => {
    expect(plainText('x'.repeat(50), 10)).toHaveLength(10);
    expect(plainText('  ', 10)).toBeNull();
    expect(plainText(null, 10)).toBeNull();
  });
});
