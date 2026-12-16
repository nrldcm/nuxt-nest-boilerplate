import { durationMs } from './duration.js';

describe('durationMs', () => {
  it.each([
    ['500ms', 500],
    ['30s', 30_000],
    ['15m', 900_000],
    ['2h', 7_200_000],
    ['7d', 604_800_000],
  ])('parses %s', (value, expected) => {
    expect(durationMs(value)).toBe(expected);
  });

  it.each(['', '15', 'm', '1w', '-1d', '1.5h'])('rejects %j', (value) => {
    expect(() => durationMs(value)).toThrow('Invalid duration');
  });
});
