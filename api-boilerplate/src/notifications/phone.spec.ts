import { countriesOf, isSmsAllowed, maskEmail, maskPhone, normalizePhone } from './phone.js';

describe('normalizePhone', () => {
  it.each([
    ['+639171234567', '+639171234567'],
    ['09171234567', '+639171234567'],
    ['+63 917 123 4567', '+639171234567'],
    ['0063 917-123-4567', '+639171234567'],
    ['(+1) 415 555 2671', '+14155552671'],
  ])('normalizes %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it.each(['', '12345', 'abc', '+0123456789', '639171234567', '+63917123456789012'])('rejects %j', (input) => {
    expect(normalizePhone(input)).toBeNull();
  });
});

describe('countries and masking', () => {
  it('finds the country by the longest dial prefix', () => {
    expect(countriesOf('+639171234567')).toEqual(['PH']);
    expect(countriesOf('+353871234567')).toEqual(['IE']);
    expect(countriesOf('+14155552671')).toEqual(['US', 'CA']);
    expect(countriesOf('+9999999999')).toEqual([]);
  });

  it('checks the allow-list', () => {
    expect(isSmsAllowed('+639171234567', ['PH'])).toBe(true);
    expect(isSmsAllowed('+639171234567', ['US'])).toBe(false);
    expect(isSmsAllowed('+14155552671', ['CA'])).toBe(true);
    expect(isSmsAllowed('+9999999999', ['PH'])).toBe(false);
  });

  it('masks phone numbers and emails', () => {
    expect(maskPhone('+639171234567')).toBe('+63•••••4567');
    expect(maskEmail('ana@example.com')).toBe('a•••@example.com');
    expect(maskEmail('nonsense')).toBe('•••');
  });
});
