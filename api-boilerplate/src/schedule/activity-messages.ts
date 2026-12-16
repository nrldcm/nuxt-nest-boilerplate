import { renderTemplate } from '../notifications/templates.js';
import type { ActivityImpact, ActivityStatus, ActivityType } from './entities/scheduled-activity.entity.js';

export type NoticeKind = 'scheduled' | 'reminder' | 'start' | 'end' | 'moved' | 'cancelled' | 'missed';

export interface MessageContext {
  type: ActivityType;
  title: string;
  startsAt: Date;
  endsAt: Date | null;
  timezone: string;
  impact: ActivityImpact;
  affected: readonly string[];
  message: string | null;
}

export interface RenderedNotice {
  title: string;
  body: string;
  severity: 'info' | 'warning';
}

const NOUN: Record<ActivityType, string> = {
  restart: 'update',
  update: 'update',
  config_change: 'update',
  maintenance: 'maintenance',
  feature_downtime: 'downtime',
  custom: 'notice',
};

const part = (parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';

function parts(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(date);
}

/** "10:00 PM" */
export function formatTime(date: Date, timeZone: string): string {
  const p = parts(date, timeZone);
  return `${part(p, 'hour')}:${part(p, 'minute')} ${part(p, 'dayPeriod').toUpperCase()}`;
}

/** "Sun, Dec 15" */
export function formatDay(date: Date, timeZone: string): string {
  const p = parts(date, timeZone);
  return `${part(p, 'weekday')}, ${part(p, 'month')} ${part(p, 'day')}`;
}

/** "Sun, Dec 15, 10:00 PM" */
export function formatWhen(date: Date, timeZone: string): string {
  return `${formatDay(date, timeZone)}, ${formatTime(date, timeZone)}`;
}

/** "Manila time" for Asia/Manila, "UTC" for UTC. */
export function zoneLabel(timeZone: string): string {
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') return 'UTC';
  const city = timeZone.split('/').pop()!.replaceAll('_', ' ');
  return `${city} time`;
}

const sameDay = (a: Date, b: Date, timeZone: string) => formatDay(a, timeZone) === formatDay(b, timeZone);

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

export function durationPhrase(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return minutes === 1 ? 'a minute' : `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return plural(hours, 'hour');
  return plural(Math.round(hours / 24), 'day');
}

export function relativePhrase(minutes: number): string {
  if (minutes % 1440 === 0) return `in ${plural(minutes / 1440, 'day')}`;
  if (minutes % 60 === 0) return `in ${plural(minutes / 60, 'hour')}`;
  return `in ${plural(minutes, 'minute')}`;
}

function list(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const isAre = (items: readonly string[]) => (items.length > 1 ? 'are' : 'is');
const severityOf = (impact: ActivityImpact): 'info' | 'warning' => (impact === 'unavailable' ? 'warning' : 'info');
const withNote = (text: string, note: string | null) => (note ? `${text} ${note}` : text);

function impactSentence(ctx: MessageContext): string {
  const length = ctx.endsAt ? durationPhrase(ctx.endsAt.getTime() - ctx.startsAt.getTime()) : null;
  const forHowLong = length ? `for about ${length}` : 'for a short while';
  switch (ctx.impact) {
    case 'none':
      return 'Nothing changes for you.';
    case 'slow':
      return `The app may be slow ${forHowLong}.`;
    case 'partial':
      return `${ctx.affected.length > 0 ? `${list(ctx.affected)} may` : 'Some features may'} not work ${forHowLong}.`;
    case 'unavailable':
      return `The app may be unavailable ${forHowLong}.`;
  }
}

function advice(ctx: MessageContext): string {
  const parts: string[] = [];
  if (ctx.impact === 'partial' || ctx.impact === 'unavailable') parts.push('Please save your work before then.');
  if ((ctx.type === 'restart' || ctx.type === 'config_change') && ctx.impact !== 'none') parts.push('You may be signed out briefly.');
  return parts.join(' ');
}

function warning(ctx: MessageContext): string {
  const base = ctx.type === 'feature_downtime' ? 'Everything else keeps working.' : [impactSentence(ctx), advice(ctx)].filter(Boolean).join(' ');
  return withNote(base, ctx.message);
}

function windowPhrase(ctx: MessageContext): string {
  const day = formatDay(ctx.startsAt, ctx.timezone);
  if (!ctx.endsAt) return `from ${formatWhen(ctx.startsAt, ctx.timezone)}`;
  const end = sameDay(ctx.startsAt, ctx.endsAt, ctx.timezone) ? formatTime(ctx.endsAt, ctx.timezone) : formatWhen(ctx.endsAt, ctx.timezone);
  return `on ${day} from ${formatTime(ctx.startsAt, ctx.timezone)} to ${end}`;
}

function nowDoing(ctx: MessageContext): string {
  const until = ctx.endsAt ? `until ${sameDay(ctx.startsAt, ctx.endsAt, ctx.timezone) ? formatTime(ctx.endsAt, ctx.timezone) : formatWhen(ctx.endsAt, ctx.timezone)}` : 'for a few minutes';
  switch (ctx.impact) {
    case 'none':
      return 'Nothing changes for you.';
    case 'slow':
      return `The app may be slow ${until}.`;
    case 'partial':
      return `${ctx.affected.length > 0 ? `${list(ctx.affected)} may` : 'Some features may'} not work ${until}.`;
    case 'unavailable':
      return `The app may be unavailable ${until}.`;
  }
}

/** The plain-language wording of one notice. It never uses technical terms. */
export function renderNotice(kind: NoticeKind, ctx: MessageContext, options: { minutes?: number } = {}): RenderedNotice {
  const noun = NOUN[ctx.type];
  const custom = ctx.type === 'custom';
  const feature = ctx.type === 'feature_downtime';
  const when = `${formatWhen(ctx.startsAt, ctx.timezone)} (${zoneLabel(ctx.timezone)})`;
  const what = list(ctx.affected);
  const severity = severityOf(ctx.impact);
  switch (kind) {
    case 'scheduled':
      return {
        severity,
        title: feature ? `${capitalize(what)} ${isAre(ctx.affected)} unavailable ${windowPhrase(ctx)} (${zoneLabel(ctx.timezone)})` : custom ? `${ctx.title} on ${when}` : `Planned ${noun} on ${when}`,
        body: warning(ctx),
      };
    case 'reminder': {
      const minutes = options.minutes ?? 60;
      const time = formatTime(ctx.startsAt, ctx.timezone);
      return {
        severity,
        title: feature
          ? `Reminder: ${what} will be unavailable ${relativePhrase(minutes)} (${time})`
          : custom
            ? `Reminder: ${ctx.title} ${relativePhrase(minutes)} (${time})`
            : `Reminder: ${noun} ${relativePhrase(minutes)} (${time})`,
        body: warning(ctx),
      };
    }
    case 'start':
      return {
        severity,
        title: feature ? `${capitalize(what)} ${isAre(ctx.affected)} unavailable now` : custom ? `${ctx.title} is happening now` : `${capitalize(noun)} in progress`,
        body: feature
          ? withNote(ctx.endsAt ? `Everything else keeps working. ${capitalize(what)} should be back around ${formatTime(ctx.endsAt, ctx.timezone)}.` : 'Everything else keeps working.', ctx.message)
          : withNote(nowDoing(ctx), ctx.message),
      };
    case 'end':
      return {
        severity: 'info',
        title: 'All done!',
        body: feature ? `${capitalize(what)} ${isAre(ctx.affected)} working again. Thanks for your patience.` : 'Everything is working normally again. Thanks for your patience.',
      };
    case 'moved':
      return {
        severity,
        title: feature ? `The downtime of ${what} has moved to ${when}` : custom ? `${ctx.title} has moved to ${when}` : `The ${noun} has moved to ${when}`,
        body: warning(ctx),
      };
    case 'cancelled':
      return {
        severity: 'info',
        title: feature ? `The planned downtime of ${what} is cancelled` : custom ? `${ctx.title} is cancelled` : `The planned ${noun} is cancelled`,
        body: 'Nothing changes for you.',
      };
    case 'missed':
      return {
        severity: 'info',
        title: feature ? `The planned downtime of ${what} did not go ahead` : custom ? `${ctx.title} did not go ahead` : `The planned ${noun} did not go ahead`,
        body: 'Nothing changes for you. We will let you know when there is a new time.',
      };
  }
}

export interface BannerText {
  title: string;
  message: string;
}

/** The thin banner shown above every page: the planned notice before the start, the progress notice during it. */
export function renderBanner(ctx: MessageContext, status: ActivityStatus): BannerText {
  if (status === 'in_progress') {
    const notice = renderNotice('start', ctx);
    return { title: notice.title, message: notice.body };
  }
  const noun = NOUN[ctx.type];
  const feature = ctx.type === 'feature_downtime';
  const title = feature ? `${capitalize(list(ctx.affected))} will be unavailable` : ctx.type === 'custom' ? ctx.title : `Planned ${noun}`;
  return { title, message: renderNotice('scheduled', ctx).body };
}

export interface ChannelPreview {
  inApp: { title: string; body: string; severity: 'info' | 'warning' };
  email: { subject: string; text: string } | null;
  sms: string | null;
}

/** Exactly what each channel carries for a notice: the email and text come from the same template the sender uses. */
export function renderChannels(notice: RenderedNotice, channels: readonly string[]): ChannelPreview {
  const rendered = renderTemplate('notification', { firstName: '', title: notice.title, body: notice.body });
  return {
    inApp: { title: notice.title, body: notice.body, severity: notice.severity },
    email: channels.includes('email') ? { subject: rendered.subject, text: rendered.text } : null,
    sms: channels.includes('sms') ? rendered.sms : null,
  };
}
