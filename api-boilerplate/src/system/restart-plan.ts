import type { InstanceStatus, RestartMode } from './entities/service-instance.entity.js';

export interface InstanceRow {
  id: string;
  status: InstanceStatus;
  startedAt: Date;
  lastSeenAt: Date;
  restartRequestedAt: Date | null;
  restartMode: RestartMode | null;
  restartRequestId: string | null;
}

export interface RestartTiming {
  now: Date;
  /** An instance not heard from for this long counts as gone. */
  staleMs: number;
  /** A rolling restart that waits this long for an instance to come back is stopped. */
  rollingTimeoutMs: number;
}

export type RestartDecision = 'none' | 'go' | 'wait' | 'stalled';

export const isStale = (row: Pick<InstanceRow, 'lastSeenAt'>, timing: Pick<RestartTiming, 'now' | 'staleMs'>): boolean =>
  timing.now.getTime() - row.lastSeenAt.getTime() > timing.staleMs;

export const effectiveStatus = (row: Pick<InstanceRow, 'status' | 'lastSeenAt'>, timing: Pick<RestartTiming, 'now' | 'staleMs'>): InstanceStatus =>
  row.status !== 'offline' && row.status !== 'restarting' && isStale(row, timing) ? 'offline' : row.status;

const alive = (row: InstanceRow, timing: RestartTiming) => {
  const status = effectiveStatus(row, timing);
  return status === 'online' || status === 'draining';
};

/**
 * Decides what an instance does about a restart request found on its own row, given every instance of
 * the service. Instances restart one at a time in rolling mode, and the next one waits until each that
 * left has been replaced by a new process that is online.
 */
export function restartDecision(self: InstanceRow, peers: readonly InstanceRow[], timing: RestartTiming): RestartDecision {
  if (!self.restartRequestedAt || !self.restartRequestId) return 'none';
  if (self.restartMode !== 'rolling') return 'go';

  const requested = peers.filter((row) => row.restartRequestId === self.restartRequestId);
  const gone = requested.filter((row) => row.status === 'restarting' || effectiveStatus(row, timing) === 'offline');
  const returned = peers.filter((row) => row.status === 'online' && !isStale(row, timing) && row.startedAt > self.restartRequestedAt!);

  if (requested.some((row) => row.id !== self.id && row.status === 'draining' && alive(row, timing))) return 'wait';
  if (gone.length > returned.length) {
    const lastLeft = Math.max(...gone.map((row) => row.lastSeenAt.getTime()));
    return timing.now.getTime() - lastLeft > timing.rollingTimeoutMs ? 'stalled' : 'wait';
  }
  const waiting = requested
    .filter((row) => row.status === 'online' && !isStale(row, timing) && row.restartRequestedAt !== null)
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime() || a.id.localeCompare(b.id));
  return waiting[0]?.id === self.id ? 'go' : 'wait';
}

/** True once every instance named by the request has left and a new process has taken its place (or the request was dropped). */
export function restartSettled(requestId: string, rows: readonly InstanceRow[], timing: RestartTiming): boolean {
  const active = rows.filter((row) => row.restartRequestId === requestId && row.restartRequestedAt !== null);
  if (active.length === 0) return true;
  if (active.some((row) => row.status !== 'restarting' && effectiveStatus(row, timing) !== 'offline')) return false;
  const since = Math.min(...active.map((row) => row.restartRequestedAt!.getTime()));
  const returned = rows.filter((row) => row.status === 'online' && !isStale(row, timing) && row.startedAt.getTime() > since && row.restartRequestId === null);
  return returned.length >= active.length;
}
