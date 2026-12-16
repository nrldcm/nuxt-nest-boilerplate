import { DEFAULT_IMPACT, changedFields, draftFromInput, draftWithPatch, type ActivityDraft } from './activity-rules.js';
import type { CreateActivityInput, UpdateActivityInput } from './schedule.schemas.js';
import { createActivitySchema, updateActivitySchema } from './schedule.schemas.js';

const NOW = new Date('2026-12-10T00:00:00Z');
const hours = (n: number) => new Date(NOW.getTime() + n * 3600_000).toISOString();

const parse = (input: Record<string, unknown>): CreateActivityInput => createActivitySchema.parse({ title: 'A planned job', startsAt: hours(48), ...input });
const draft = (input: Record<string, unknown>) => draftFromInput(parse(input), 'Asia/Manila', NOW);
const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as { getResponse(): { errorCode: string } }).getResponse().errorCode;
  }
  return null;
};

describe('draftFromInput', () => {
  it('stores times in UTC whatever offset they were sent with', () => {
    const result = draft({ type: 'update', startsAt: '2026-12-15T22:00:00+08:00', endsAt: '2026-12-15T22:30:00+08:00' });
    expect(result.startsAt.toISOString()).toBe('2026-12-15T14:00:00.000Z');
    expect(result.endsAt?.toISOString()).toBe('2026-12-15T14:30:00.000Z');
    expect(draft({ type: 'update', startsAt: '2026-12-15T14:00:00Z' }).startsAt.toISOString()).toBe('2026-12-15T14:00:00.000Z');
  });

  it('applies defaults by type', () => {
    expect(draft({ type: 'restart', payload: {} })).toMatchObject({ impact: DEFAULT_IMPACT.restart, payload: { service: 'api', mode: 'rolling' }, timezone: 'Asia/Manila', audience: 'all', reminders: [1440, 60, 15], channels: [] });
    expect(draft({ type: 'custom' }).impact).toBe('none');
    expect(draft({ type: 'update', timezone: 'UTC', impact: 'slow' })).toMatchObject({ timezone: 'UTC', impact: 'slow' });
  });

  it('refuses a start time in the past, or too far away', () => {
    expect(codeOf(() => draft({ type: 'update', startsAt: hours(-1) }))).toBe('starts_in_past');
    expect(codeOf(() => draft({ type: 'update', startsAt: NOW.toISOString() }))).toBe('starts_in_past');
    expect(codeOf(() => draft({ type: 'update', startsAt: hours(24 * 400) }))).toBe('starts_too_far');
  });

  it('checks the end time', () => {
    expect(codeOf(() => draft({ type: 'update', endsAt: hours(47) }))).toBe('ends_before_start');
    expect(codeOf(() => draft({ type: 'update', endsAt: hours(48) }))).toBe('ends_before_start');
    expect(codeOf(() => draft({ type: 'update', endsAt: hours(48 + 24 * 15) }))).toBe('too_long');
    expect(draft({ type: 'update', endsAt: hours(49) }).endsAt).not.toBeNull();
  });

  it('needs an end time when something has to be switched back', () => {
    expect(codeOf(() => draft({ type: 'maintenance' }))).toBe('ends_required');
    expect(codeOf(() => draft({ type: 'feature_downtime', payload: { features: ['auth.signup'] } }))).toBe('ends_required');
    expect(draft({ type: 'maintenance', endsAt: hours(49) }).endsAt).not.toBeNull();
  });

  it('only accepts known features and names them in plain words', () => {
    expect(codeOf(() => draft({ type: 'feature_downtime', endsAt: hours(49), payload: { features: ['nope.nothing'] } }))).toBe('unknown_features');
    const result = draft({ type: 'feature_downtime', endsAt: hours(49), payload: { features: ['auth.social.facebook', 'auth.social.facebook'] } });
    expect(result.payload.features).toEqual(['auth.social.facebook']);
    expect(result.affected).toEqual(['Facebook sign-in']);
    expect(draft({ type: 'feature_downtime', endsAt: hours(49), payload: { features: ['auth.signup'] }, affected: ['Creating accounts'] }).affected).toEqual(['Creating accounts']);
  });

  it('needs a configuration version for a configuration change', () => {
    expect(() => createActivitySchema.parse({ title: 'Apply it', startsAt: hours(48), type: 'config_change', payload: {} })).toThrow();
    expect(draft({ type: 'config_change', payload: { version: 3 } }).payload).toEqual({ service: 'api', version: 3, restart: 'rolling' });
  });

  it('sorts and de-duplicates reminders, roles and channels', () => {
    const result = draft({ type: 'update', reminders: [15, 1440, 15, 60], audience: ['admin', 'admin'], channels: ['email', 'email'] });
    expect(result).toMatchObject({ reminders: [1440, 60, 15], audience: ['admin'], channels: ['email'] });
  });

  it('rejects malformed requests at the schema', () => {
    const bad = (input: Record<string, unknown>) => createActivitySchema.safeParse({ title: 'A planned job', startsAt: hours(48), type: 'update', ...input }).success;
    expect(bad({ startsAt: 'tomorrow' })).toBe(false);
    expect(bad({ startsAt: '2026-12-15T22:00:00' })).toBe(false);
    expect(bad({ timezone: 'Mars/Olympus' })).toBe(false);
    expect(bad({ impact: 'catastrophic' })).toBe(false);
    expect(bad({ audience: [] })).toBe(false);
    expect(bad({ reminders: [0] })).toBe(false);
    expect(bad({ channels: ['pigeon'] })).toBe(false);
    expect(bad({ type: 'shell', payload: { command: 'ls' } })).toBe(false);
    expect(bad({ type: 'restart', payload: { service: 'api', command: 'rm -rf /' } })).toBe(false);
    expect(bad({ extra: true })).toBe(false);
    expect(bad({ title: 'x' })).toBe(false);
  });
});

describe('draftWithPatch', () => {
  const current: ActivityDraft = draft({ type: 'restart', payload: { service: 'api', mode: 'rolling' }, endsAt: hours(49) });
  const patch = (input: Record<string, unknown>): UpdateActivityInput => updateActivitySchema.parse(input);

  it('moves the start and keeps the rest', () => {
    const moved = draftWithPatch(current, patch({ startsAt: hours(40) }), NOW);
    expect(moved.startsAt.toISOString()).toBe(hours(40));
    expect(moved.payload).toEqual(current.payload);
    expect(changedFields(current, moved)).toEqual(['startsAt']);
  });

  it('does not ask for a future start time when the time is not being changed', () => {
    const later = new Date(current.startsAt.getTime() + 1000);
    expect(draftWithPatch(current, patch({ title: 'Renamed job' }), later).title).toBe('Renamed job');
  });

  it('refuses a new start time in the past', () => {
    expect(codeOf(() => draftWithPatch(current, patch({ startsAt: hours(-5) }), NOW))).toBe('starts_in_past');
  });

  it('clears the end time with null, unless the type needs one', () => {
    expect(draftWithPatch(current, patch({ endsAt: null }), NOW).endsAt).toBeNull();
    const maintenance = draft({ type: 'maintenance', endsAt: hours(49) });
    expect(codeOf(() => draftWithPatch(maintenance, patch({ endsAt: null }), NOW))).toBe('ends_required');
  });

  it('only accepts payload fields of its own type', () => {
    expect(codeOf(() => draftWithPatch(current, patch({ payload: { features: ['auth.signup'] } }), NOW))).toBe('payload_mismatch');
    expect(draftWithPatch(current, patch({ payload: { mode: 'all' } }), NOW).payload).toEqual({ service: 'api', mode: 'all' });
  });

  it('reports every changed field', () => {
    const changed = draftWithPatch(current, patch({ impact: 'slow', message: 'Hello', audience: ['admin'], reminders: [30] }), NOW);
    expect(changedFields(current, changed).sort()).toEqual(['audience', 'impact', 'message', 'reminders']);
    expect(changedFields(current, current)).toEqual([]);
  });

  it('needs at least one field', () => {
    expect(updateActivitySchema.safeParse({}).success).toBe(false);
    expect(updateActivitySchema.safeParse({ type: 'custom' }).success).toBe(false);
  });
});
