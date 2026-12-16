import { isLocalNetworkIp } from '../../common/ip.js';
import type { SessionEndReason, UserSessionEntity } from '../entities/user-session.entity.js';
import { sessionStatus, type SessionStatus } from './session-status.js';

export interface SessionLocation {
  country: string | null;
  countryName: string | null;
  region: string | null;
  city: string | null;
  label: string;
}

/** The single sign-on app a session was issued to. */
export interface SessionAppView {
  clientId: string;
  /** Fresh from the app's record; "An app that was removed" once the app is deleted. */
  name: string;
  /** A confidential app: its sign-in comes from the app's own server, so the browser, system and place shown would be that server's. */
  serverSide: boolean;
  removed: boolean;
}

/** What is looked up about an app to describe its sessions. */
export interface SessionApp {
  name: string;
  serverSide: boolean;
}

export const REMOVED_APP_NAME = 'An app that was removed';

export interface SessionView {
  id: string;
  userId: string;
  current: boolean;
  status: SessionStatus;
  endReason: SessionEndReason | null;
  label: string;
  browser: string;
  os: string;
  deviceType: UserSessionEntity['deviceType'];
  ip: string | null;
  ipFirst: string | null;
  location: SessionLocation | null;
  authMethod: string;
  mfaMethod: string | null;
  app: SessionAppView | null;
  createdAt: string;
  lastSeenAt: string;
  lastActiveAt: string;
  expiresAt: string;
  endedAt: string | null;
}

export const LOCAL_NETWORK_LABEL = 'Local network';

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

function countryName(code: string | null): string | null {
  if (!code) return null;
  try {
    return regionNames.of(code) ?? null;
  } catch {
    return null;
  }
}

export function locationOf(row: Pick<UserSessionEntity, 'ipLast' | 'country' | 'region' | 'city'>): SessionLocation | null {
  if (isLocalNetworkIp(row.ipLast)) return { country: null, countryName: null, region: null, city: null, label: LOCAL_NETWORK_LABEL };
  if (!row.country && !row.region && !row.city) return null;
  const name = countryName(row.country);
  const label = [row.city, row.region, name ?? row.country].filter((part): part is string => !!part).join(', ');
  return { country: row.country, countryName: name, region: row.region, city: row.city, label };
}

export function sessionLabel(row: Pick<UserSessionEntity, 'userAgent' | 'browser' | 'os'>): string {
  return row.userAgent ? `${row.browser} on ${row.os}` : 'Unknown device';
}

/** A removed app is treated as server-side: nothing is known about it, and a server's browser details would mislead. */
export function appOf(row: Pick<UserSessionEntity, 'clientId'>, apps?: ReadonlyMap<string, SessionApp>): SessionAppView | null {
  if (!row.clientId) return null;
  const app = apps?.get(row.clientId);
  return app
    ? { clientId: row.clientId, name: app.name, serverSide: app.serverSide, removed: false }
    : { clientId: row.clientId, name: REMOVED_APP_NAME, serverSide: true, removed: true };
}

export function toSessionView(row: UserSessionEntity, now: Date, currentSessionId?: string, apps?: ReadonlyMap<string, SessionApp>): SessionView {
  return {
    id: row.id,
    userId: row.userId,
    current: row.id === currentSessionId,
    status: sessionStatus(row, now),
    endReason: row.endReason,
    label: sessionLabel(row),
    browser: row.browser,
    os: row.os,
    deviceType: row.deviceType,
    ip: row.ipLast,
    ipFirst: row.ipFirst,
    location: locationOf(row),
    authMethod: row.authMethod,
    mfaMethod: row.mfaMethod,
    app: appOf(row, apps),
    createdAt: row.createdAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    lastActiveAt: row.lastActiveAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
  };
}
