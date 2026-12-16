import { ACTIVE_WINDOW_MS, SEEN_WINDOW_MS, sessionStatus, type SessionTimes } from './session-status.js';

const now = new Date('2026-01-01T12:00:00.000Z');
const ago = (ms: number) => new Date(now.getTime() - ms);
const row = (overrides: Partial<SessionTimes> = {}): SessionTimes => ({
  endedAt: null,
  endReason: null,
  expiresAt: new Date(now.getTime() + 86_400_000),
  lastSeenAt: ago(5_000),
  lastActiveAt: ago(5_000),
  ...overrides,
});

describe('sessionStatus', () => {
  it('is active when seen within 90 s and active within 5 min', () => {
    expect(sessionStatus(row(), now)).toBe('active');
    expect(sessionStatus(row({ lastSeenAt: ago(SEEN_WINDOW_MS - 1), lastActiveAt: ago(ACTIVE_WINDOW_MS - 1) }), now)).toBe('active');
  });

  it('is idle when seen but without input for 5 min', () => {
    expect(sessionStatus(row({ lastActiveAt: ago(ACTIVE_WINDOW_MS) }), now)).toBe('idle');
  });

  it('is offline from 90 s without a heartbeat, whatever the last activity', () => {
    expect(sessionStatus(row({ lastSeenAt: ago(SEEN_WINDOW_MS) }), now)).toBe('offline');
    expect(sessionStatus(row({ lastSeenAt: ago(3_600_000), lastActiveAt: ago(3_600_000) }), now)).toBe('offline');
  });

  it('is terminated once ended, whatever the timestamps say', () => {
    expect(sessionStatus(row({ endedAt: ago(1_000), endReason: 'logout' }), now)).toBe('terminated');
    expect(sessionStatus(row({ endedAt: ago(1_000), endReason: 'refresh_reuse' }), now)).toBe('terminated');
  });

  it('is expired when the family lapsed, ended lazily or not', () => {
    expect(sessionStatus(row({ expiresAt: ago(1) }), now)).toBe('expired');
    expect(sessionStatus(row({ expiresAt: ago(10), endedAt: ago(10), endReason: 'expired' }), now)).toBe('expired');
  });
});
