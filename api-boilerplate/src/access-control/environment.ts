import type { EnvironmentAttributes } from './attributes.js';

const HOUR_MS = 3_600_000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', hour: '2-digit', weekday: 'short' });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Hour (0-23) and day of the week (0 = Sunday) on the clock of a time zone. Intl knows its daylight saving rules. */
export function localClock(now: Date, timeZone: string): Pick<EnvironmentAttributes, 'localHour' | 'localDay'> {
  const parts = formatterFor(timeZone).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return { localHour: Number(value('hour')), localDay: WEEKDAYS.indexOf(value('weekday')) };
}

export function environmentAt(now: Date, ip: string, timeZone: string): EnvironmentAttributes {
  return { ip, hour: now.getUTCHours(), dayOfWeek: now.getUTCDay(), ...localClock(now, timeZone) };
}

const TIME_KEYS = ['hour', 'dayOfWeek', 'localHour', 'localDay'] as const;

/**
 * The environment of a simulation. The UTC and the local clock must describe the same moment, so one given half
 * (for example local Monday 09:00) also sets the other: a rule on either clock then answers as it would at that
 * moment. Values that no moment has (both clocks given, not matching) are used as they are.
 */
export function simulatedEnvironment(
  input: Partial<EnvironmentAttributes>,
  now: Date,
  currentIp: string,
  timeZone: string,
): EnvironmentAttributes {
  const current = environmentAt(now, input.ip ?? currentIp, timeZone);
  const given = Object.fromEntries(TIME_KEYS.filter((key) => input[key] !== undefined).map((key) => [key, input[key]])) as Partial<EnvironmentAttributes>;
  if (Object.keys(given).length === 0) return current;

  const wanted = { ...given };
  if (given.hour !== undefined && given.dayOfWeek === undefined && given.localDay === undefined) wanted.dayOfWeek = current.dayOfWeek;
  if (given.dayOfWeek !== undefined && given.hour === undefined && given.localHour === undefined) wanted.hour = current.hour;
  if (given.localHour !== undefined && given.localDay === undefined && given.dayOfWeek === undefined) wanted.localDay = current.localDay;
  if (given.localDay !== undefined && given.localHour === undefined && given.hour === undefined) wanted.localHour = current.localHour;

  for (let step = 0; step <= 7 * 24; step++) {
    for (const offset of step === 0 ? [0] : [step, -step]) {
      const candidate = environmentAt(new Date(now.getTime() + offset * HOUR_MS), current.ip, timeZone);
      if (TIME_KEYS.every((key) => wanted[key] === undefined || wanted[key] === candidate[key])) return candidate;
    }
  }
  return { ...current, ...wanted };
}
