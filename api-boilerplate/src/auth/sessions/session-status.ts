import type { SessionEndReason } from '../entities/user-session.entity.js';

/** A session that sent nothing for this long is offline. Heartbeats come every 30 s. */
export const SEEN_WINDOW_MS = 90_000;
/** A session with no user input for this long is idle. */
export const ACTIVE_WINDOW_MS = 300_000;

export const SESSION_STATUSES = ['active', 'idle', 'offline', 'terminated', 'expired'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export interface SessionTimes {
  endedAt: Date | null;
  endReason: SessionEndReason | null;
  expiresAt: Date;
  lastSeenAt: Date;
  lastActiveAt: Date;
}

/** Derived from the stored timestamps on every read; never stored. */
export function sessionStatus(row: SessionTimes, now: Date): SessionStatus {
  if (row.endedAt) return row.endReason === 'expired' ? 'expired' : 'terminated';
  if (row.expiresAt <= now) return 'expired';
  const nowMs = now.getTime();
  if (nowMs - row.lastSeenAt.getTime() >= SEEN_WINDOW_MS) return 'offline';
  return nowMs - row.lastActiveAt.getTime() >= ACTIVE_WINDOW_MS ? 'idle' : 'active';
}
