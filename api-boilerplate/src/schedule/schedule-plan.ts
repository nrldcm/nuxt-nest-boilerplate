import type { ActivityStatus, ActivityType } from './entities/scheduled-activity.entity.js';

export interface PlannedActivity {
  type: ActivityType;
  status: ActivityStatus;
  startsAt: Date;
  endsAt: Date | null;
  startedAt: Date | null;
  endedAt: Date | null;
  reminders: readonly number[];
  revision: number;
  scheduledAt: Date;
  announced: boolean;
}

export type PlanStep =
  | { kind: 'start' }
  | { kind: 'missed'; lateMs: number }
  | { kind: 'end' }
  | { kind: 'settle' }
  | { kind: 'reminder'; minutes: number; skip: boolean };

/** Types that finish when the restart they asked for is over, rather than at a fixed end time. */
export const SETTLES = new Set<ActivityType>(['restart', 'config_change']);
/** Types whose end time switches something back. They cannot be scheduled without one. */
export const REQUIRES_END = new Set<ActivityType>(['maintenance', 'feature_downtime']);

export const noticeKey = {
  scheduled: () => 'scheduled',
  moved: (revision: number) => `moved:${revision}`,
  reminder: (revision: number, minutes: number) => `r${revision}:${minutes}`,
  start: () => 'start',
  end: () => 'end',
  cancelled: () => 'cancelled',
  missed: () => 'missed',
  failed: () => 'failed',
};

/**
 * What is due for one activity at `now`. Pure: the runner does the work and records it, so a crash
 * between two steps just means the next tick plans the same step again.
 */
export function planActivity(activity: PlannedActivity, claimed: ReadonlySet<string>, now: Date, graceMs: number): PlanStep[] {
  if (!activity.announced && activity.status === 'scheduled') {
    const lateMs = now.getTime() - activity.startsAt.getTime();
    return lateMs > graceMs ? [{ kind: 'missed', lateMs }] : [];
  }
  if (activity.status === 'scheduled' || (activity.status === 'in_progress' && !activity.startedAt)) {
    const lateMs = now.getTime() - activity.startsAt.getTime();
    if (lateMs > graceMs) return [{ kind: 'missed', lateMs }];
    if (lateMs >= 0) return [{ kind: 'start' }];
    return reminderSteps(activity, claimed, now);
  }
  if (activity.status !== 'in_progress' || activity.endedAt) return [];
  if (SETTLES.has(activity.type)) return [{ kind: 'settle' }];
  return activity.endsAt && activity.endsAt <= now ? [{ kind: 'end' }] : [];
}

function reminderSteps(activity: PlannedActivity, claimed: ReadonlySet<string>, now: Date): PlanStep[] {
  const due = [...new Set(activity.reminders)]
    .filter((minutes) => {
      const fireAt = activity.startsAt.getTime() - minutes * 60_000;
      return fireAt <= now.getTime() && fireAt >= activity.scheduledAt.getTime() && !claimed.has(noticeKey.reminder(activity.revision, minutes));
    })
    .sort((a, b) => a - b);
  // Only the most recent reminder is worth sending; the earlier ones that were missed are marked done.
  return due.map((minutes, index) => ({ kind: 'reminder' as const, minutes, skip: index > 0 }));
}
