import { durationPhrase, formatTime, formatWhen, relativePhrase, renderBanner, renderChannels, renderNotice, zoneLabel, type MessageContext, type NoticeKind } from './activity-messages.js';
import { ACTIVITY_IMPACTS, ACTIVITY_TYPES } from './entities/scheduled-activity.entity.js';

// Sun, Dec 15 2026 14:00 UTC = 10:00 PM in Manila
const START = new Date('2026-12-15T14:00:00Z');
const base: MessageContext = {
  type: 'update',
  title: 'Spring update',
  startsAt: START,
  endsAt: new Date(START.getTime() + 15 * 60_000),
  timezone: 'Asia/Manila',
  impact: 'unavailable',
  affected: [],
  message: null,
};
const ctx = (patch: Partial<MessageContext> = {}): MessageContext => ({ ...base, ...patch });

const TECHNICAL = /restart|instance|config|deploy|database|server|migration|supervis|api\b|\bcode\b|error/i;

describe('time formatting', () => {
  it('writes times in the activity time zone', () => {
    expect(formatWhen(START, 'Asia/Manila')).toBe('Tue, Dec 15, 10:00 PM');
    expect(formatTime(START, 'Asia/Manila')).toBe('10:00 PM');
    expect(formatTime(START, 'UTC')).toBe('2:00 PM');
    expect(formatTime(START, 'America/New_York')).toBe('9:00 AM');
  });

  it('moves to the next day when the zone is ahead of UTC', () => {
    expect(formatWhen(new Date('2026-12-15T20:30:00Z'), 'Asia/Manila')).toBe('Wed, Dec 16, 4:30 AM');
    expect(formatWhen(new Date('2026-12-15T20:30:00Z'), 'UTC')).toBe('Tue, Dec 15, 8:30 PM');
  });

  it('follows daylight saving time', () => {
    expect(formatTime(new Date('2026-07-01T14:00:00Z'), 'America/New_York')).toBe('10:00 AM');
    expect(formatTime(new Date('2026-12-01T14:00:00Z'), 'America/New_York')).toBe('9:00 AM');
  });

  it('names a zone in plain words', () => {
    expect(zoneLabel('Asia/Manila')).toBe('Manila time');
    expect(zoneLabel('America/New_York')).toBe('New York time');
    expect(zoneLabel('UTC')).toBe('UTC');
  });

  it('describes durations and reminders', () => {
    expect(durationPhrase(30_000)).toBe('a minute');
    expect(durationPhrase(15 * 60_000)).toBe('15 minutes');
    expect(durationPhrase(60 * 60_000)).toBe('1 hour');
    expect(durationPhrase(3 * 3600_000)).toBe('3 hours');
    expect(durationPhrase(49 * 3600_000)).toBe('2 days');
    expect(relativePhrase(1440)).toBe('in 1 day');
    expect(relativePhrase(60)).toBe('in 1 hour');
    expect(relativePhrase(15)).toBe('in 15 minutes');
    expect(relativePhrase(180)).toBe('in 3 hours');
  });
});

describe('notice wording', () => {
  it('announces a planned update with the time, the effect and what to do', () => {
    const notice = renderNotice('scheduled', ctx());
    expect(notice.title).toBe(`Planned update on ${formatWhen(START, 'Asia/Manila')} (Manila time)`);
    expect(notice.body).toBe('The app may be unavailable for about 15 minutes. Please save your work before then.');
    expect(notice.severity).toBe('warning');
  });

  it('tells people they may be signed out when a restart or configuration change is announced', () => {
    for (const type of ['restart', 'config_change'] as const) {
      expect(renderNotice('scheduled', ctx({ type })).body).toContain('You may be signed out briefly.');
    }
    expect(renderNotice('scheduled', ctx({ type: 'update' })).body).not.toContain('signed out');
    expect(renderNotice('scheduled', ctx({ type: 'restart', impact: 'none' })).body).toBe('Nothing changes for you.');
  });

  it('reminds with a relative time', () => {
    expect(renderNotice('reminder', ctx(), { minutes: 60 }).title).toBe('Reminder: update in 1 hour (10:00 PM)');
    expect(renderNotice('reminder', ctx(), { minutes: 1440 }).title).toBe('Reminder: update in 1 day (10:00 PM)');
    expect(renderNotice('reminder', ctx(), { minutes: 15 }).title).toBe('Reminder: update in 15 minutes (10:00 PM)');
  });

  it('says what is unavailable for a feature downtime', () => {
    const feature = ctx({ type: 'feature_downtime', impact: 'partial', affected: ['Facebook sign-in'], endsAt: new Date(START.getTime() + 3600_000) });
    expect(renderNotice('scheduled', feature).title).toBe('Facebook sign-in is unavailable on Tue, Dec 15 from 10:00 PM to 11:00 PM (Manila time)');
    expect(renderNotice('scheduled', feature).body).toBe('Everything else keeps working.');
    expect(renderNotice('scheduled', { ...feature, affected: ['Facebook sign-in', 'Google sign-in'] }).title).toContain('Facebook sign-in and Google sign-in are unavailable');
    expect(renderNotice('start', feature).title).toBe('Facebook sign-in is unavailable now');
    expect(renderNotice('end', feature).body).toBe('Facebook sign-in is working again. Thanks for your patience.');
    expect(renderNotice('scheduled', { ...feature, message: 'You can still sign in with your email or Google.' }).body).toBe('Everything else keeps working. You can still sign in with your email or Google.');
  });

  it('covers start, end, move, cancel and a missed start', () => {
    expect(renderNotice('start', ctx())).toMatchObject({ title: 'Update in progress', body: expect.stringContaining('may be unavailable until 10:15 PM') });
    expect(renderNotice('start', ctx({ endsAt: null })).body).toBe('The app may be unavailable for a few minutes.');
    expect(renderNotice('start', ctx({ impact: 'partial', endsAt: null })).body).toBe('Some features may not work for a few minutes.');
    expect(renderNotice('end', ctx())).toEqual({ severity: 'info', title: 'All done!', body: 'Everything is working normally again. Thanks for your patience.' });
    expect(renderNotice('moved', ctx()).title).toBe(`The update has moved to ${formatWhen(START, 'Asia/Manila')} (Manila time)`);
    expect(renderNotice('cancelled', ctx())).toEqual({ severity: 'info', title: 'The planned update is cancelled', body: 'Nothing changes for you.' });
    expect(renderNotice('missed', ctx()).title).toBe('The planned update did not go ahead');
  });

  it('uses the headline of a custom notice and adds the custom note', () => {
    const custom = ctx({ type: 'custom', title: 'Office closed for the holidays', impact: 'none', message: 'Support is back on Jan 2.' });
    expect(renderNotice('scheduled', custom).title).toBe(`Office closed for the holidays on ${formatWhen(START, 'Asia/Manila')} (Manila time)`);
    expect(renderNotice('scheduled', custom).body).toBe('Nothing changes for you. Support is back on Jan 2.');
    expect(renderNotice('cancelled', custom).title).toBe('Office closed for the holidays is cancelled');
  });

  it('is a warning only when the app may be unavailable', () => {
    for (const impact of ACTIVITY_IMPACTS) {
      expect(renderNotice('scheduled', ctx({ impact })).severity).toBe(impact === 'unavailable' ? 'warning' : 'info');
    }
    for (const kind of ['end', 'cancelled', 'missed'] as const) expect(renderNotice(kind, ctx()).severity).toBe('info');
  });

  it('never uses a technical word, for any type, impact or notice', () => {
    const kinds: NoticeKind[] = ['scheduled', 'reminder', 'start', 'end', 'moved', 'cancelled', 'missed'];
    for (const type of ACTIVITY_TYPES) {
      for (const impact of ACTIVITY_IMPACTS) {
        for (const endsAt of [base.endsAt, null]) {
          for (const kind of kinds) {
            const notice = renderNotice(kind, ctx({ type, impact, endsAt, title: 'Holiday notice', affected: ['Facebook sign-in'] }), { minutes: 60 });
            expect(`${notice.title} ${notice.body}`, `${type} ${impact} ${kind}`).not.toMatch(TECHNICAL);
          }
        }
      }
    }
  });

  it('keeps titles short enough for the inbox', () => {
    expect(renderNotice('scheduled', ctx({ type: 'feature_downtime', affected: ['A very long feature name', 'Another long feature name', 'A third long feature name'] })).title.length).toBeLessThan(200);
  });
});

describe('banner and channels', () => {
  it('shows a short headline before the start and the progress line during it', () => {
    expect(renderBanner(ctx(), 'scheduled')).toEqual({ title: 'Planned update', message: 'The app may be unavailable for about 15 minutes. Please save your work before then.' });
    expect(renderBanner(ctx(), 'in_progress').title).toBe('Update in progress');
    expect(renderBanner(ctx({ type: 'feature_downtime', affected: ['Facebook sign-in'] }), 'scheduled').title).toBe('Facebook sign-in will be unavailable');
  });

  it('renders the email and text from the template the sender uses, only for the chosen channels', () => {
    const notice = renderNotice('scheduled', ctx());
    const all = renderChannels(notice, ['email', 'sms']);
    expect(all.inApp).toEqual({ title: notice.title, body: notice.body, severity: 'warning' });
    expect(all.email?.subject).toBe(notice.title);
    expect(all.email?.text).toContain(notice.body);
    expect(all.sms).toContain(notice.body.slice(0, 20));
    expect(renderChannels(notice, [])).toMatchObject({ email: null, sms: null });
  });
});
