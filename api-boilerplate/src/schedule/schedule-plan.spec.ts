import { noticeKey, planActivity, type PlannedActivity } from './schedule-plan.js';

const MIN = 60_000;
const NOW = new Date('2026-12-15T14:00:00Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MIN);
const GRACE = 30 * MIN;

function activity(patch: Partial<PlannedActivity> = {}): PlannedActivity {
  return { type: 'maintenance', status: 'scheduled', startsAt: at(0), endsAt: at(30), startedAt: null, endedAt: null, reminders: [1440, 60, 15], revision: 1, scheduledAt: at(-3 * 1440), announced: true, ...patch };
}
const plan = (a: PlannedActivity, claimed: string[] = [], now = NOW) => planActivity(a, new Set(claimed), now, GRACE);

describe('planActivity', () => {
  describe('starting', () => {
    it('starts at the start time', () => {
      expect(plan(activity())).toEqual([{ kind: 'start' }]);
    });

    it('starts a little late after downtime', () => {
      expect(plan(activity({ startsAt: at(-10) }))).toEqual([{ kind: 'start' }]);
      expect(plan(activity({ startsAt: at(-30) }))).toEqual([{ kind: 'start' }]);
    });

    it('never starts as a surprise: more than 30 minutes late it is marked missed', () => {
      expect(plan(activity({ startsAt: at(-31) }))).toEqual([{ kind: 'missed', lateMs: 31 * MIN }]);
      expect(plan(activity({ startsAt: at(-600) }))).toEqual([{ kind: 'missed', lateMs: 600 * MIN }]);
    });

    it('resumes a start that was claimed but never finished, on the same terms', () => {
      expect(plan(activity({ status: 'in_progress', startsAt: at(-2) }))).toEqual([{ kind: 'start' }]);
      expect(plan(activity({ status: 'in_progress', startsAt: at(-45) }))).toEqual([{ kind: 'missed', lateMs: 45 * MIN }]);
    });

    it('waits for an approval, and gives up on one that came too late', () => {
      expect(plan(activity({ announced: false }))).toEqual([]);
      expect(plan(activity({ announced: false, startsAt: at(-31) }))).toEqual([{ kind: 'missed', lateMs: 31 * MIN }]);
    });
  });

  describe('reminders', () => {
    it('sends each reminder when its time comes', () => {
      expect(plan(activity({ startsAt: at(1440) }), [], NOW)).toEqual([{ kind: 'reminder', minutes: 1440, skip: false }]);
      expect(plan(activity({ startsAt: at(60) }), [noticeKey.reminder(1, 1440)])).toEqual([{ kind: 'reminder', minutes: 60, skip: false }]);
      expect(plan(activity({ startsAt: at(15) }), [noticeKey.reminder(1, 1440), noticeKey.reminder(1, 60)])).toEqual([{ kind: 'reminder', minutes: 15, skip: false }]);
    });

    it('sends nothing before the first reminder is due', () => {
      expect(plan(activity({ startsAt: at(2000) }))).toEqual([]);
    });

    it('does not repeat a reminder that was already sent', () => {
      expect(plan(activity({ startsAt: at(10) }), [noticeKey.reminder(1, 1440), noticeKey.reminder(1, 60), noticeKey.reminder(1, 15)])).toEqual([]);
    });

    it('sends only the latest of several reminders that were missed, and skips the rest', () => {
      expect(plan(activity({ startsAt: at(10) }))).toEqual([
        { kind: 'reminder', minutes: 15, skip: false },
        { kind: 'reminder', minutes: 60, skip: true },
        { kind: 'reminder', minutes: 1440, skip: true },
      ]);
    });

    it('does not send reminders that were already past when the activity was scheduled', () => {
      expect(plan(activity({ startsAt: at(90), scheduledAt: at(-1) }))).toEqual([]);
      expect(plan(activity({ startsAt: at(45), scheduledAt: at(-1) }))).toEqual([]);
    });

    it('starts the reminders over after a reschedule', () => {
      const moved = activity({ startsAt: at(60), revision: 2, scheduledAt: at(-5) });
      expect(plan(moved, [noticeKey.reminder(1, 60)])).toEqual([{ kind: 'reminder', minutes: 60, skip: false }]);
      expect(plan(moved, [noticeKey.reminder(2, 60)])).toEqual([]);
    });

    it('ignores a duplicated reminder time', () => {
      expect(plan(activity({ startsAt: at(60), reminders: [60, 60] }))).toEqual([{ kind: 'reminder', minutes: 60, skip: false }]);
    });
  });

  describe('finishing', () => {
    const running = (patch: Partial<PlannedActivity> = {}) => activity({ status: 'in_progress', startsAt: at(-10), startedAt: at(-10), ...patch });

    it('ends a timed activity at its end time', () => {
      expect(plan(running({ endsAt: at(1) }))).toEqual([]);
      expect(plan(running({ endsAt: at(0) }))).toEqual([{ kind: 'end' }]);
      expect(plan(running({ endsAt: at(-500) }))).toEqual([{ kind: 'end' }]);
    });

    it('ends late rather than never, however late', () => {
      expect(plan(running({ endsAt: at(-5000) }))).toEqual([{ kind: 'end' }]);
    });

    it('settles a restart or configuration change when what it started is over', () => {
      expect(plan(running({ type: 'restart', endsAt: null }))).toEqual([{ kind: 'settle' }]);
      expect(plan(running({ type: 'config_change', endsAt: at(100) }))).toEqual([{ kind: 'settle' }]);
    });

    it('does nothing for an activity that is finished or has no end', () => {
      expect(plan(running({ endsAt: null }))).toEqual([]);
      expect(plan(running({ endsAt: at(-1), endedAt: at(0) }))).toEqual([]);
      expect(plan(activity({ status: 'completed' }))).toEqual([]);
      expect(plan(activity({ status: 'cancelled' }))).toEqual([]);
      expect(plan(activity({ status: 'failed' }))).toEqual([]);
    });
  });
});

describe('noticeKey', () => {
  it('keeps keys short and distinct per revision', () => {
    expect(noticeKey.reminder(2, 1440)).toBe('r2:1440');
    expect(noticeKey.moved(3)).toBe('moved:3');
    expect(new Set([noticeKey.scheduled(), noticeKey.start(), noticeKey.end(), noticeKey.cancelled(), noticeKey.missed(), noticeKey.failed()]).size).toBe(6);
  });
});
