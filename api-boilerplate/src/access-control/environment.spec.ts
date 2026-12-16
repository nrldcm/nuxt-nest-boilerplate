import { environmentAt, localClock, simulatedEnvironment } from './environment.js';

describe('localClock', () => {
  it('crosses into the next local day before UTC does', () => {
    // Sunday 23:30 UTC is Monday 07:30 in Manila.
    expect(localClock(new Date('2026-03-08T23:30:00Z'), 'Asia/Manila')).toEqual({ localHour: 7, localDay: 1 });
    expect(localClock(new Date('2026-03-08T23:30:00Z'), 'UTC')).toEqual({ localHour: 23, localDay: 0 });
  });

  it('writes midnight as 0, not 24', () => {
    expect(localClock(new Date('2026-03-08T16:00:00Z'), 'Asia/Manila')).toEqual({ localHour: 0, localDay: 1 });
  });

  it('follows daylight saving time', () => {
    // New York moves from UTC-5 to UTC-4 on 2026-03-08 at 07:00 UTC, and back on 2026-11-01 at 06:00 UTC.
    expect(localClock(new Date('2026-03-08T06:59:00Z'), 'America/New_York').localHour).toBe(1);
    expect(localClock(new Date('2026-03-08T07:00:00Z'), 'America/New_York').localHour).toBe(3);
    expect(localClock(new Date('2026-11-01T05:59:00Z'), 'America/New_York').localHour).toBe(1);
    expect(localClock(new Date('2026-11-01T06:00:00Z'), 'America/New_York').localHour).toBe(1);
    expect(localClock(new Date('2026-01-15T14:00:00Z'), 'America/New_York').localHour).toBe(9);
    expect(localClock(new Date('2026-07-15T13:00:00Z'), 'America/New_York').localHour).toBe(9);
  });

  it('handles zones with a half hour', () => {
    expect(localClock(new Date('2026-03-08T18:29:00Z'), 'Asia/Kolkata')).toEqual({ localHour: 23, localDay: 0 });
    expect(localClock(new Date('2026-03-08T18:30:00Z'), 'Asia/Kolkata')).toEqual({ localHour: 0, localDay: 1 });
  });
});

describe('simulatedEnvironment', () => {
  const now = new Date('2026-03-10T10:15:00Z'); // Tuesday; 18:15 in Manila
  const simulate = (input: Parameters<typeof simulatedEnvironment>[0], zone = 'Asia/Manila') => simulatedEnvironment(input, now, '10.0.0.1', zone);

  it('is the current moment when nothing is given', () => {
    expect(simulate({})).toEqual(environmentAt(now, '10.0.0.1', 'Asia/Manila'));
    expect(simulate({ ip: '203.0.113.1' })).toEqual({ ip: '203.0.113.1', hour: 10, dayOfWeek: 2, localHour: 18, localDay: 2 });
  });

  it('moves the UTC clock along with a local time', () => {
    expect(simulate({ localHour: 9, localDay: 1 })).toMatchObject({ localHour: 9, localDay: 1, hour: 1, dayOfWeek: 1 });
    expect(simulate({ localHour: 3, localDay: 1 })).toMatchObject({ localHour: 3, localDay: 1, hour: 19, dayOfWeek: 0 });
  });

  it('keeps today when only the hour or only the day is given, on either clock', () => {
    expect(simulate({ hour: 23 })).toMatchObject({ hour: 23, dayOfWeek: 2, localHour: 7, localDay: 3 });
    expect(simulate({ dayOfWeek: 6 })).toMatchObject({ hour: 10, dayOfWeek: 6, localHour: 18, localDay: 6 });
    expect(simulate({ localHour: 2 })).toMatchObject({ localHour: 2, localDay: 2, hour: 18, dayOfWeek: 1 });
    expect(simulate({ localDay: 0 })).toMatchObject({ localHour: 18, localDay: 0, hour: 10, dayOfWeek: 0 });
  });

  it('uses contradicting clocks as they were given', () => {
    expect(simulate({ hour: 0, dayOfWeek: 1, localHour: 0, localDay: 1 })).toMatchObject({ hour: 0, dayOfWeek: 1, localHour: 0, localDay: 1 });
  });
});
