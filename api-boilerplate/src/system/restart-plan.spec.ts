import { effectiveStatus, restartDecision, restartSettled, type InstanceRow, type RestartTiming } from './restart-plan.js';

const NOW = new Date('2026-12-15T10:00:00Z');
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
const timing: RestartTiming = { now: NOW, staleMs: 30_000, rollingTimeoutMs: 180_000 };
const REQ = 'req-1';

function row(id: string, patch: Partial<InstanceRow> = {}): InstanceRow {
  return { id, status: 'online', startedAt: at(-3600), lastSeenAt: at(-2), restartRequestedAt: null, restartMode: null, restartRequestId: null, ...patch };
}
const requested = (id: string, mode: 'single' | 'rolling' | 'all', patch: Partial<InstanceRow> = {}) =>
  row(id, { restartRequestedAt: at(-10), restartMode: mode, restartRequestId: REQ, ...patch });

describe('restartDecision', () => {
  it('does nothing without a request', () => {
    expect(restartDecision(row('a'), [row('a'), row('b')], timing)).toBe('none');
  });

  it.each(['single', 'all'] as const)('goes at once in %s mode', (mode) => {
    const self = requested('a', mode);
    expect(restartDecision(self, [self, requested('b', mode)], timing)).toBe('go');
  });

  it('restarts one instance at a time in rolling mode, oldest first', () => {
    const a = requested('a', 'rolling', { startedAt: at(-5000) });
    const b = requested('b', 'rolling', { startedAt: at(-4000) });
    expect(restartDecision(a, [a, b], timing)).toBe('go');
    expect(restartDecision(b, [a, b], timing)).toBe('wait');
  });

  it('waits while another instance is draining', () => {
    const a = requested('a', 'rolling', { status: 'draining' });
    const b = requested('b', 'rolling');
    expect(restartDecision(b, [a, b], timing)).toBe('wait');
  });

  it('waits until the instance that left has been replaced, then goes', () => {
    const gone = requested('a', 'rolling', { status: 'restarting', lastSeenAt: at(-20) });
    const b = requested('b', 'rolling');
    expect(restartDecision(b, [gone, b], timing)).toBe('wait');
    const replacement = row('a2', { startedAt: at(-3) });
    expect(restartDecision(b, [gone, b, replacement], timing)).toBe('go');
  });

  it('stops a rolling restart whose replacement never comes back', () => {
    const gone = requested('a', 'rolling', { status: 'restarting', lastSeenAt: at(-400) });
    const b = requested('b', 'rolling');
    expect(restartDecision(b, [gone, b], timing)).toBe('stalled');
  });

  it('counts an instance that stopped reporting as gone', () => {
    const crashed = requested('a', 'rolling', { lastSeenAt: at(-120) });
    const b = requested('b', 'rolling');
    expect(effectiveStatus(crashed, timing)).toBe('offline');
    expect(restartDecision(b, [crashed, b], timing)).toBe('wait');
  });

  it('ignores a draining instance that stopped reporting', () => {
    const dead = requested('a', 'rolling', { status: 'draining', lastSeenAt: at(-300) });
    const b = requested('b', 'rolling');
    expect(restartDecision(b, [dead, b], { ...timing, rollingTimeoutMs: 1_000_000 })).toBe('wait');
  });
});

describe('restartSettled', () => {
  it('is false while an instance still has to go', () => {
    expect(restartSettled(REQ, [requested('a', 'all'), requested('b', 'all')], timing)).toBe(false);
  });

  it('is false until every instance that left has a replacement', () => {
    const a = requested('a', 'all', { status: 'restarting' });
    const b = requested('b', 'all', { status: 'restarting' });
    expect(restartSettled(REQ, [a, b, row('a2', { startedAt: at(-1) })], timing)).toBe(false);
    expect(restartSettled(REQ, [a, b, row('a2', { startedAt: at(-1) }), row('b2', { startedAt: at(-1) })], timing)).toBe(true);
  });

  it('is true for an unknown request and for one that was dropped', () => {
    expect(restartSettled('nope', [row('a')], timing)).toBe(true);
    expect(restartSettled(REQ, [requested('a', 'rolling', { restartRequestedAt: null })], timing)).toBe(true);
  });

  it('does not count a process that started before the request as a replacement', () => {
    const a = requested('a', 'single', { status: 'restarting' });
    expect(restartSettled(REQ, [a, row('old', { startedAt: at(-3600) })], timing)).toBe(false);
  });
});
