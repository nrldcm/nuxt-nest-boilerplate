import type { UserSessionEntity } from '../entities/user-session.entity.js';
import { appOf, LOCAL_NETWORK_LABEL, locationOf, REMOVED_APP_NAME, sessionLabel, toSessionView } from './session-view.js';

const now = new Date('2026-01-01T12:00:00.000Z');
const row = (overrides: Partial<UserSessionEntity> = {}): UserSessionEntity => ({
  id: 's1',
  userId: 'u1',
  familyId: 'f1',
  deviceIdHash: 'h',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120',
  browser: 'Chrome',
  os: 'Windows',
  deviceType: 'desktop',
  ipFirst: '8.8.8.8',
  ipLast: '8.8.4.4',
  country: 'PH',
  region: 'Metro Manila',
  city: 'Manila',
  authMethod: 'google',
  mfaMethod: 'sms',
  clientId: null,
  inappUsedStep: null,
  createdAt: new Date(now.getTime() - 3_600_000),
  lastSeenAt: new Date(now.getTime() - 10_000),
  lastActiveAt: new Date(now.getTime() - 10_000),
  expiresAt: new Date(now.getTime() + 86_400_000),
  endedAt: null,
  endReason: null,
  ...overrides,
});

describe('locationOf', () => {
  it('labels a located session with the country name', () => {
    expect(locationOf(row())).toEqual({ country: 'PH', countryName: 'Philippines', region: 'Metro Manila', city: 'Manila', label: 'Manila, Metro Manila, Philippines' });
  });

  it('works with only a country', () => {
    expect(locationOf(row({ region: null, city: null }))?.label).toBe('Philippines');
  });

  it('labels private addresses as the local network, whatever was stored', () => {
    expect(locationOf(row({ ipLast: '192.168.1.5', country: null, region: null, city: null }))?.label).toBe(LOCAL_NETWORK_LABEL);
    expect(locationOf(row({ ipLast: '::1' }))).toMatchObject({ label: LOCAL_NETWORK_LABEL, country: null });
  });

  it('is null when nothing is known', () => {
    expect(locationOf(row({ country: null, region: null, city: null }))).toBeNull();
  });
});

describe('sessionLabel', () => {
  it('names browser and system', () => {
    expect(sessionLabel(row())).toBe('Chrome on Windows');
  });

  it('admits when there was no user agent', () => {
    expect(sessionLabel(row({ userAgent: null, browser: 'Unknown browser', os: 'Unknown OS' }))).toBe('Unknown device');
  });
});

describe('toSessionView', () => {
  it('derives the status, marks the current session and formats the dates', () => {
    const view = toSessionView(row(), now, 's1');
    expect(view).toMatchObject({ id: 's1', current: true, status: 'active', endReason: null, ip: '8.8.4.4', ipFirst: '8.8.8.8', authMethod: 'google', mfaMethod: 'sms', endedAt: null });
    expect(view.lastSeenAt).toBe('2026-01-01T11:59:50.000Z');
    expect(toSessionView(row(), now, 'other').current).toBe(false);
    expect(toSessionView(row(), now).current).toBe(false);
  });

  it('shows why a session ended', () => {
    const ended = row({ endedAt: now, endReason: 'revoked_by_admin' });
    expect(toSessionView(ended, now)).toMatchObject({ status: 'terminated', endReason: 'revoked_by_admin', endedAt: now.toISOString() });
  });
});

describe('appOf', () => {
  const apps = new Map([
    ['pub', { name: 'Single-page app', serverSide: false }],
    ['srv', { name: 'Billing', serverSide: true }],
  ]);

  it('is null for a sign-in to this server', () => {
    expect(appOf(row(), apps)).toBeNull();
    expect(toSessionView(row(), now).app).toBeNull();
  });

  it('names the app from its current record and says whether it signs in from a server', () => {
    expect(appOf(row({ clientId: 'pub' }), apps)).toEqual({ clientId: 'pub', name: 'Single-page app', serverSide: false, removed: false });
    expect(toSessionView(row({ clientId: 'srv' }), now, undefined, apps).app).toEqual({ clientId: 'srv', name: 'Billing', serverSide: true, removed: false });
  });

  it('shows an app that no longer exists as removed, and treats it as server-side', () => {
    expect(appOf(row({ clientId: 'gone' }), apps)).toEqual({ clientId: 'gone', name: REMOVED_APP_NAME, serverSide: true, removed: true });
    expect(appOf(row({ clientId: 'gone' }))?.removed).toBe(true);
    expect(REMOVED_APP_NAME).toBe('An app that was removed');
  });
});
