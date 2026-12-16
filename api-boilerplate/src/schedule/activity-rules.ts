import { ApiException } from '../common/http/api-exception.js';
import { isFeatureKey } from '../settings/features.js';
import { featureName } from './feature-names.js';
import type { ActivityAudience, ActivityImpact, ActivityPayload, ActivityType, ExtraChannel } from './entities/scheduled-activity.entity.js';
import { REQUIRES_END } from './schedule-plan.js';
import type { CreateActivityInput, UpdateActivityInput } from './schedule.schemas.js';

const MAX_LEAD_MS = 366 * 24 * 3600_000;
const MAX_LENGTH_MS = 14 * 24 * 3600_000;

export const DEFAULT_IMPACT: Record<ActivityType, ActivityImpact> = {
  restart: 'unavailable',
  config_change: 'unavailable',
  maintenance: 'unavailable',
  update: 'unavailable',
  feature_downtime: 'partial',
  custom: 'none',
};

export interface ActivityDraft {
  type: ActivityType;
  title: string;
  startsAt: Date;
  endsAt: Date | null;
  timezone: string;
  payload: ActivityPayload;
  audience: ActivityAudience;
  impact: ActivityImpact;
  affected: string[];
  message: string | null;
  channels: ExtraChannel[];
  reminders: number[];
}

const bad = (errorCode: string, message: string) => new ApiException(400, errorCode, message);

function normalizePayload(type: ActivityType, payload: ActivityPayload): ActivityPayload {
  switch (type) {
    case 'restart':
      return { service: payload.service ?? 'api', mode: payload.mode ?? 'rolling' };
    case 'config_change':
      return { service: payload.service ?? 'api', version: payload.version ?? 0, restart: payload.restart ?? 'rolling' };
    case 'feature_downtime':
      return { features: [...new Set(payload.features ?? [])] };
    default:
      return {};
  }
}

/** The checks every activity passes, whether it is new, changed or only previewed. */
export function finishDraft(draft: ActivityDraft, now: Date, timeChanged: boolean): ActivityDraft {
  const payload = normalizePayload(draft.type, draft.payload);
  if (draft.type === 'feature_downtime') {
    const unknown = (payload.features ?? []).filter((key) => !isFeatureKey(key));
    if (unknown.length > 0) throw bad('unknown_features', `These features are not known: ${unknown.join(', ')}`);
  }
  if (draft.type === 'config_change' && !payload.version) throw bad('version_required', 'Choose the configuration version to apply');
  if (timeChanged) {
    if (draft.startsAt.getTime() <= now.getTime()) throw bad('starts_in_past', 'The start time must be in the future');
    if (draft.startsAt.getTime() - now.getTime() > MAX_LEAD_MS) throw bad('starts_too_far', 'The start time is more than a year away');
  }
  if (draft.endsAt) {
    if (draft.endsAt.getTime() <= draft.startsAt.getTime()) throw bad('ends_before_start', 'The end time must be after the start time');
    if (draft.endsAt.getTime() - draft.startsAt.getTime() > MAX_LENGTH_MS) throw bad('too_long', 'An activity cannot last longer than 14 days');
  } else if (REQUIRES_END.has(draft.type)) {
    throw bad('ends_required', 'This kind of activity needs an end time');
  }
  const affected = draft.affected.length > 0 ? draft.affected : draft.type === 'feature_downtime' ? (payload.features ?? []).map(featureName) : [];
  return {
    ...draft,
    payload,
    affected,
    reminders: [...new Set(draft.reminders)].sort((a, b) => b - a),
    channels: [...new Set(draft.channels)],
    audience: draft.audience === 'all' ? 'all' : [...new Set(draft.audience)],
  };
}

export function draftFromInput(input: CreateActivityInput, defaultTimeZone: string, now: Date): ActivityDraft {
  return finishDraft(
    {
      type: input.type,
      title: input.title,
      startsAt: new Date(input.startsAt),
      endsAt: input.endsAt ? new Date(input.endsAt) : null,
      timezone: input.timezone ?? defaultTimeZone,
      payload: input.payload as ActivityPayload,
      audience: input.audience,
      impact: input.impact ?? DEFAULT_IMPACT[input.type],
      affected: input.affected,
      message: input.message ?? null,
      channels: input.channels,
      reminders: input.reminders,
    },
    now,
    true,
  );
}

const PAYLOAD_FIELDS: Record<ActivityType, readonly string[]> = {
  restart: ['service', 'mode'],
  config_change: ['service', 'version', 'restart'],
  feature_downtime: ['features'],
  maintenance: [],
  update: [],
  custom: [],
};

export function draftWithPatch(current: ActivityDraft, patch: UpdateActivityInput, now: Date): ActivityDraft {
  const allowed = PAYLOAD_FIELDS[current.type];
  const foreign = Object.keys(patch.payload ?? {}).filter((field) => !allowed.includes(field));
  if (foreign.length > 0) throw bad('payload_mismatch', `A ${current.type.replaceAll('_', ' ')} activity has no setting called ${foreign.join(', ')}`);
  const startsAt = patch.startsAt ? new Date(patch.startsAt) : current.startsAt;
  const endsAt = patch.endsAt === undefined ? current.endsAt : patch.endsAt ? new Date(patch.endsAt) : null;
  const timeChanged = startsAt.getTime() !== current.startsAt.getTime();
  return finishDraft(
    {
      ...current,
      title: patch.title ?? current.title,
      startsAt,
      endsAt,
      timezone: patch.timezone ?? current.timezone,
      payload: { ...current.payload, ...(patch.payload as ActivityPayload | undefined) },
      audience: patch.audience ?? current.audience,
      impact: patch.impact ?? current.impact,
      affected: patch.affected ?? current.affected,
      message: patch.message === undefined ? current.message : patch.message,
      channels: patch.channels ?? current.channels,
      reminders: patch.reminders ?? current.reminders,
    },
    now,
    timeChanged,
  );
}

export const sameInstant = (a: Date | null, b: Date | null): boolean => (a?.getTime() ?? null) === (b?.getTime() ?? null);

/** Names of the fields that differ between two drafts, for the audit entry. */
export function changedFields(before: ActivityDraft, after: ActivityDraft): string[] {
  const fields: string[] = [];
  for (const key of ['title', 'timezone', 'impact', 'message'] as const) if (before[key] !== after[key]) fields.push(key);
  if (!sameInstant(before.startsAt, after.startsAt)) fields.push('startsAt');
  if (!sameInstant(before.endsAt, after.endsAt)) fields.push('endsAt');
  for (const key of ['payload', 'audience', 'affected', 'channels', 'reminders'] as const) if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) fields.push(key);
  return fields;
}
