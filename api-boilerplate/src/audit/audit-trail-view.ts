import { parseUserAgent } from '../common/user-agent.js';
import { findKey } from '../system/config-registry.js';
import { isTrailAction } from './audit-classes.js';
import { fieldLabel, featureLabel, humanize, settingsSectionLabel, targetTypeLabel } from './audit-labels.js';
import { REDACTED, SECRET_FIELD, TRAIL_KEY, flattenDiff, type FieldChanges } from './audit-changes.js';
import type { AuditTrailEntity } from './entities/audit-trail.entity.js';

/**
 * Turns a stored audit entry into what an administrator or auditor reads: one plain sentence, who did it to what,
 * and the before and after of every changed field. Pure: no I/O, so every rule is tested without a database.
 */

export interface TrailChange {
  field: string;
  label: string;
  /** Plain text, or null when the field was empty. */
  from: string | null;
  to: string | null;
  /** A secret: it changed, and nobody can see the values. */
  secret: boolean;
}

export interface TrailEntry {
  id: string;
  summary: string;
  action: string;
  actionLabel: string;
  actor: { id: string | null; name: string };
  target: { type: string; typeLabel: string; id: string | null; label: string } | null;
  changes: TrailChange[];
  at: string;
  ip: string | null;
  device: string | null;
  outcome: 'success' | 'denied' | 'failure';
}

/** The words for one action: a short label for filters, and the verb phrase in two tenses. `{t}` is the target, `{ts}` its possessive. */
interface ActionWords {
  label: string;
  type: string;
  /** Infinitive, after "was not allowed to" / "tried to". */
  verb: string;
  past: string;
}

const w = (type: string, label: string, verb: string, past: string): ActionWords => ({ type, label, verb, past });

export const ACTION_WORDS: Record<string, ActionWords> = {
  'users:create': w('users', 'Account created', 'create {ts} account', 'created {ts} account'),
  'users:update': w('users', 'Account updated', 'update {ts} account', 'updated {ts} account'),
  'users:manage-status': w('users', 'Account status changed', 'change the status of {ts} account', 'changed the status of {ts} account'),
  'users:assign-roles': w('users', 'Roles changed', 'change the roles of {ts} account', 'changed the roles of {ts} account'),
  'users:unlock': w('users', 'Account unlocked', 'unlock {ts} account', 'unlocked {ts} account'),
  'users:revoke-sessions': w('users', 'Signed out everywhere', 'sign {t} out of every session', 'signed {t} out of every session'),
  'users:revoke-session': w('users', 'Signed out of a session', 'sign {t} out of a session', 'signed {t} out of a session'),
  'users:reset-password': w('users', 'Password reset', 'set a new password for {t}', 'set a new password for {t}'),
  'users:reset-mfa': w('users', 'Two-step verification reset', 'reset two-step verification for {t}', 'reset two-step verification for {t}'),
  'users:approve': w('users', 'Sign-up approved', 'approve the sign-up of {t}', 'approved the sign-up of {t}'),
  'users:reject': w('users', 'Sign-up rejected', 'reject the sign-up of {t}', 'rejected the sign-up of {t}'),
  'users:delete': w('users', 'Account deleted', 'delete {ts} account', 'deleted {ts} account'),
  'users:signup': w('users', 'Signed up', 'sign up', 'signed up'),
  'roles:create': w('roles', 'Role created', 'create the role {t}', 'created the role {t}'),
  'roles:update': w('roles', 'Role updated', 'update the role {t}', 'updated the role {t}'),
  'roles:update-grants': w('roles', 'Role permissions changed', 'change what the role {t} can do', 'changed what the role {t} can do'),
  'roles:delete': w('roles', 'Role deleted', 'delete the role {t}', 'deleted the role {t}'),
  'policies:create': w('policies', 'Access policy created', 'create the access policy {t}', 'created the access policy {t}'),
  'policies:update': w('policies', 'Access policy updated', 'update the access policy {t}', 'updated the access policy {t}'),
  'policies:delete': w('policies', 'Access policy deleted', 'delete the access policy {t}', 'deleted the access policy {t}'),
  'settings:update': w('settings', 'Settings changed', 'change the {tl}', 'changed the {tl}'),
  'settings:maintenance': w('settings', 'Maintenance mode changed', 'change maintenance mode', 'changed maintenance mode'),
  'settings:feature-switch': w('settings', 'Feature switched', 'change the switch for {t}', 'changed the switch for {t}'),
  'audit:retention-purge': w('settings', 'Old entries deleted', 'delete old audit entries', 'deleted old audit entries'),
  'sso-clients:create': w('sso-clients', 'Connected app added', 'add the connected app {t}', 'added the connected app {t}'),
  'sso-clients:update': w('sso-clients', 'Connected app updated', 'update the connected app {t}', 'updated the connected app {t}'),
  'sso-clients:rotate-secret': w('sso-clients', 'Connected app secret replaced', 'replace the secret of the connected app {t}', 'replaced the secret of the connected app {t}'),
  'sso-clients:delete': w('sso-clients', 'Connected app removed', 'remove the connected app {t}', 'removed the connected app {t}'),
  'system:config-change': w('system', 'System settings changed', 'change {t}', 'changed {t}'),
  'system:config-propose': w('system', 'System change proposed', 'propose a change to {t}', 'proposed a change to {t}'),
  'system:config-approve': w('system', 'System change approved', 'approve a change to {t}', 'approved a change to {t}'),
  'system:config-reject': w('system', 'System change rejected', 'reject a change to {t}', 'rejected a change to {t}'),
  'system:config-restore': w('system', 'System settings restored', 'restore an earlier version of {t}', 'restored an earlier version of {t}'),
  'system:console-denied': w('system', 'System console refused', 'open the system console', 'opened the system console'),
  'system:restart': w('system', 'Restart', 'restart the system', 'restarted the system'),
  'system:restart-stalled': w('system', 'Restart stalled', 'finish a restart', 'finished a restart'),
  'system:schedule': w('system', 'Activity scheduled', 'schedule a planned activity', 'scheduled a planned activity'),
  'system:activity-create': w('system', 'Planned activity scheduled', 'schedule the planned activity {t}', 'scheduled the planned activity {t}'),
  'system:activity-update': w('system', 'Planned activity updated', 'update the planned activity {t}', 'updated the planned activity {t}'),
  'system:activity-cancel': w('system', 'Planned activity cancelled', 'cancel the planned activity {t}', 'cancelled the planned activity {t}'),
  'system:activity-approve': w('system', 'Planned activity approved', 'approve the planned activity {t}', 'approved the planned activity {t}'),
  'system:activity-notice': w('system', 'Planned activity announced', 'announce the planned activity {t}', 'announced the planned activity {t}'),
  'system:activity-run': w('system', 'Planned activity started', 'start the planned activity {t}', 'started the planned activity {t}'),
  'system:activity-complete': w('system', 'Planned activity finished', 'finish the planned activity {t}', 'finished the planned activity {t}'),
  'system:activity-fail': w('system', 'Planned activity failed', 'finish the planned activity {t}', 'could not finish the planned activity {t}'),
  'auth:login': w('users', 'Sign-in', 'sign in', 'signed in'),
  'auth:oauth-login': w('users', 'Sign-in with a social account', 'sign in with a social account', 'signed in with a social account'),
  'auth:sign-out': w('users', 'Sign-out', 'sign out', 'signed out'),
  'auth:sign-out-everywhere': w('users', 'Signed out everywhere', 'sign out everywhere', 'signed out everywhere'),
  'auth:logout-all': w('users', 'Signed out everywhere', 'sign out everywhere', 'signed out everywhere'),
  'auth:lockout': w('users', 'Account locked', 'sign in', 'was locked out after too many failed attempts'),
  'auth:new-device': w('users', 'New device', 'sign in from a new device', 'signed in from a new device'),
  'auth:change-password': w('users', 'Password changed', 'change their password', 'changed their password'),
  'auth:password-reset-request': w('users', 'Password reset asked for', 'ask for a password reset', 'asked for a password reset'),
  'auth:password-reset': w('users', 'Password reset', 'reset their password', 'reset their password'),
  'auth:mfa-enroll': w('users', 'Two-step verification started', 'start setting up two-step verification', 'started setting up two-step verification'),
  'auth:mfa-enable': w('users', 'Two-step verification on', 'turn on two-step verification', 'turned on two-step verification'),
  'auth:mfa-disable': w('users', 'Two-step verification off', 'turn off two-step verification', 'turned off two-step verification'),
  'auth:mfa-recovery-codes': w('users', 'Backup codes created', 'create new backup codes', 'created new backup codes'),
  'auth:mfa-method-add': w('users', 'Verification method added', 'add a verification method', 'added a verification method'),
  'auth:mfa-failed': w('users', 'Wrong verification code', 'enter a verification code', 'entered a wrong verification code'),
  'auth:mfa-challenge': w('users', 'Verification asked for', 'finish a verification step', 'was asked for a verification step'),
  'auth:step-up': w('users', 'Identity confirmed again', 'confirm their identity again', 'confirmed their identity again'),
  'auth:step-up-start': w('users', 'Identity check started', 'start confirming their identity', 'started confirming their identity'),
  'auth:approval-request': w('users', 'Sign-in approval asked for', 'ask for a sign-in approval', 'asked for a sign-in approval'),
  'auth:approval-approve': w('users', 'Sign-in approved', 'approve a request', 'approved a request from another device'),
  'auth:approval-deny': w('users', 'Sign-in denied', 'deny a request', 'denied a request from another device'),
  'auth:approval-block': w('users', 'Device blocked from a request', 'block a device', 'blocked a device that asked to sign in'),
  'auth:approval-expire': w('users', 'Sign-in approval expired', 'answer a request', 'did not answer a request in time'),
  'auth:device-block': w('device', 'Device blocked', 'block the device {t}', 'blocked the device {t}'),
  'auth:device-unblock': w('device', 'Device unblocked', 'unblock the device {t}', 'unblocked the device {t}'),
  'auth:device-untrust': w('device', 'Device no longer trusted', 'stop trusting the device {t}', 'stopped trusting the device {t}'),
  'auth:device-rename': w('device', 'Device renamed', 'rename the device {t}', 'renamed the device {t}'),
  'auth:device-revoke': w('device', 'Device removed', 'remove the device {t}', 'removed the device {t}'),
  'auth:session-revoke': w('users', 'Signed out of a device', 'sign out of {t}', 'signed out of {t}'),
  'auth:sessions-revoke-others': w('users', 'Signed out of other devices', 'sign out of their other devices', 'signed out of their other devices'),
  'auth:security-settings': w('users', 'Security settings changed', 'change their security settings', 'changed their security settings'),
  'auth:email-change': w('users', 'Email change', 'change their email address', 'changed their email address'),
  'auth:email-verify': w('users', 'Email checked', 'check their email address', 'checked their email address'),
  'auth:email-verify-resend': w('users', 'Email check sent again', 'ask for another email check', 'asked for another email check'),
  'auth:phone-change': w('users', 'Phone number change', 'change their phone number', 'asked to change their phone number'),
  'auth:phone-verify': w('users', 'Phone number checked', 'check their phone number', 'checked their phone number'),
  'auth:inapp-authenticator-on': w('users', 'In-app authenticator on', 'turn on the in-app authenticator', 'turned on the in-app authenticator'),
  'auth:inapp-authenticator-off': w('users', 'In-app authenticator off', 'turn off the in-app authenticator', 'turned off the in-app authenticator'),
  'auth:passkey-add': w('users', 'Passkey added', 'add a passkey', 'added a passkey'),
  'auth:passkey-remove': w('users', 'Passkey removed', 'remove a passkey', 'removed a passkey'),
  'auth:passkey-rename': w('users', 'Passkey renamed', 'rename a passkey', 'renamed a passkey'),
  'auth:identity-link': w('users', 'Social account linked', 'link a social account', 'linked a social account'),
  'auth:identity-unlink': w('users', 'Social account unlinked', 'unlink a social account', 'unlinked a social account'),
  'auth:recovery-request': w('users', 'Account recovery asked for', 'ask for account recovery', 'asked for account recovery'),
  'auth:recovery-decision': w('users', 'Account recovery decided', 'decide the account recovery of {t}', 'decided the account recovery of {t}'),
  'auth:refresh-token-reused': w('users', 'Old sign-in reused', 'use an old sign-in', 'used an old sign-in again, so every session was ended'),
  'sso:authorize': w('sso-clients', 'Connected app sign-in', 'sign in to a connected app', 'signed in to a connected app'),
  'sso:token': w('sso-clients', 'Connected app access', 'get access for a connected app', 'got access for a connected app'),
  'sso:logout': w('sso-clients', 'Connected app sign-out', 'sign out of a connected app', 'signed out of a connected app'),
  'sso:code-replay': w('sso-clients', 'Connected app code reused', 'use a sign-in code again', 'used a sign-in code a second time'),
};

const ENUMISH = /^[a-z][a-z0-9_-]*$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatInstant(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

function formatOne(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string') return String(value);
  if (ISO.test(value)) return formatInstant(value);
  return ENUMISH.test(value) ? humanize(value) : value;
}

/** A stored before/after value as the text a person reads. Empty is null; an empty list reads "None". */
export function displayValue(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (Array.isArray(value)) return value.length === 0 ? 'None' : value.map(formatOne).join(', ');
  return formatOne(value);
}

/** Days an entry is kept: 0 means it is never deleted. */
const KEPT_DAYS = /(^|\.)audit(Trail|Logs)Days$/;

function displayField(field: string, value: unknown): string | null {
  if (KEPT_DAYS.test(field) && typeof value === 'number') return value === 0 ? 'Forever' : `${value} days`;
  return displayValue(value);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const asString = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);

export interface Trail {
  actor?: string;
  target?: string;
  changes?: FieldChanges;
}

export function trailOf(details: Record<string, unknown> | null): Trail {
  const raw = details?.[TRAIL_KEY];
  if (!isRecord(raw)) return {};
  const changes = isRecord(raw.changes) ? (raw.changes as FieldChanges) : undefined;
  return { ...(asString(raw.actor) ? { actor: raw.actor as string } : {}), ...(asString(raw.target) ? { target: raw.target as string } : {}), ...(changes ? { changes } : {}) };
}

/** Entries written before changes were recorded: the old before/after shapes still give something to show. */
function legacyChanges(action: string, details: Record<string, unknown> | null): FieldChanges | undefined {
  if (!details) return undefined;
  switch (action) {
    case 'users:manage-status':
      return 'from' in details || 'to' in details ? { status: { from: details.from ?? null, to: details.to ?? null } } : undefined;
    case 'users:assign-roles':
      return Array.isArray(details.from) && Array.isArray(details.to) ? { roles: { from: details.from, to: details.to } } : undefined;
    case 'users:update':
      return isRecord(details.changed) ? (Object.fromEntries(Object.entries(details.changed).filter(([, v]) => isRecord(v)).map(([k, v]) => [k, { from: (v as Record<string, unknown>).from ?? null, to: (v as Record<string, unknown>).to ?? null }])) as FieldChanges) : undefined;
    case 'settings:feature-switch':
      return typeof details.from === 'boolean' && typeof details.to === 'boolean' && details.from !== details.to
        ? { enabled: { from: details.from ? 'On' : 'Off', to: details.to ? 'On' : 'Off' } }
        : undefined;
    case 'settings:update':
    case 'settings:maintenance':
      return typeof details.key === 'string' && 'before' in details && 'after' in details
        ? flattenDiff(details.before, details.after, details.key === 'security.mfa' ? 'mfa' : details.key)
        : undefined;
    default:
      return undefined;
  }
}

function labelOfField(action: string, field: string): string {
  if (action.startsWith('system:config-')) {
    const description = findKey('api', field)?.description ?? findKey('web', field)?.description;
    if (description) return description.split(/[.:]/)[0]!.trim();
  }
  return fieldLabel(field);
}

export function toChanges(action: string, raw: FieldChanges | undefined): TrailChange[] {
  if (!raw) return [];
  return Object.entries(raw)
    .filter(([, c]) => (c as unknown) === REDACTED || (c && typeof c === 'object'))
    .map(([field, c]) => {
      const value = typeof c === 'object' ? c : { from: null, to: null };
      const secret = (c as unknown) === REDACTED || SECRET_FIELD.test(field) || value.from === REDACTED || value.to === REDACTED;
      return {
        field,
        label: labelOfField(action, field),
        from: secret ? null : displayField(field, value.from),
        to: secret ? null : displayField(field, value.to),
        secret,
      };
    })
    .filter((c) => c.secret || c.from !== c.to);
}

/** The person's name without the email part: "Maria Santos (maria@example.com)" reads "Maria Santos". */
export const shortLabel = (label: string): string => label.replace(/\s*\([^)]*@[^)]*\)\s*$/, '').trim() || label;

const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

/** Names looked up for entries that were written before names were kept. */
export interface KnownPeople {
  /** user id -> "Maria Santos (maria@example.com)" as of today */
  labels: Map<string, string>;
}

export function actionWords(action: string): ActionWords {
  const known = ACTION_WORDS[action];
  if (known) return known;
  const [group = '', rest = action] = action.split(':');
  const what = humanize(group).toLowerCase();
  const verb = humanize(rest).toLowerCase();
  return { type: group, label: humanize(action.replace(':', ' ')), verb: `${verb} ${what}`, past: `did "${verb} ${what}"` };
}

function targetOf(row: AuditTrailEntity, trail: Trail, people: KnownPeople, action: string): TrailEntry['target'] {
  const details = row.details ?? {};
  const words = actionWords(action);
  const type = words.type === 'device' ? 'device' : (row.resourceType ?? words.type ?? '');
  const id = words.type === 'device' ? asString(details.deviceId) : row.resourceId;
  let label = trail.target ?? null;
  if (!label && type === 'users' && row.resourceId) label = people.labels.get(row.resourceId) ?? asString(details.email);
  if (!label && type === 'settings') {
    label = action === 'settings:feature-switch' ? featureLabel(asString(details.feature) ?? row.resourceId ?? '') : settingsSectionLabel(asString(details.key) ?? row.resourceId ?? '');
  }
  label ??= asString(details.name) ?? asString(details.title) ?? asString(details.label) ?? asString(details.device) ?? asString(isRecord(details.before) ? details.before.name : null) ?? null;
  if (!label && type === 'users') label = 'a deleted account';
  if (!label) return null;
  return { type, typeLabel: targetTypeLabel(type), id: id ?? null, label };
}

const SPECIAL_ACTOR = 'The system';

function inlineChanges(changes: TrailChange[]): string {
  if (changes.length === 0 || changes.length > 3) return '';
  const parts: string[] = [];
  for (const c of changes) {
    if (c.secret) {
      parts.push(`${c.label} changed`);
      continue;
    }
    const from = c.from ?? 'Not set';
    const to = c.to ?? 'Not set';
    if (from.length > 40 || to.length > 40) return '';
    parts.push(`${c.label} ${from} → ${to}`);
  }
  return `: ${parts.join(', ')}`;
}

export interface SummaryInput {
  action: string;
  outcome: TrailEntry['outcome'];
  actorName: string;
  actorId: string | null;
  target: TrailEntry['target'];
  changes: TrailChange[];
}

export function buildSummary(input: SummaryInput): string {
  const words = actionWords(input.action);
  const self = !!input.target?.id && input.target.id === input.actorId && input.target.type === 'users';
  const short = input.target ? shortLabel(input.target.label) : '';
  const fill = (phrase: string): string =>
    phrase
      .replace('{ts}', self ? 'their own' : short ? `${short}'s` : 'an')
      .replace('{tl}', short ? lowerFirst(short) : 'settings')
      .replace('{t}', self ? 'themselves' : short || 'someone');
  // A switch that was turned on or off reads better than "changed the switch".
  const enabled = input.changes.find((c) => c.field === 'enabled' && (c.to === 'On' || c.to === 'Off'));
  let past = words.past;
  let verb = words.verb;
  if (input.action === 'settings:feature-switch' && enabled && input.target) {
    past = `turned ${input.target.label} ${enabled.to!.toLowerCase()}`;
    verb = `turn ${input.target.label} ${enabled.to!.toLowerCase()}`;
  }
  if (input.action === 'settings:maintenance' && enabled) {
    past = `turned maintenance mode ${enabled.to!.toLowerCase()}`;
    verb = past.replace('turned', 'turn');
  }
  const detail = input.outcome === 'success' && !input.action.startsWith('auth:') && !input.action.endsWith(':create') ? inlineChanges(input.changes) : '';
  if (input.action === 'auth:lockout') return `${input.actorName} ${fill(words.past)}`;
  if (input.outcome === 'success') return `${input.actorName} ${fill(past)}${detail}`;
  if (input.outcome === 'denied') return `${input.actorName} was not allowed to ${fill(verb)}`;
  return `${input.actorName} tried to ${fill(verb)}, but it did not work`;
}

/** One stored row as a readable entry. `people` holds the current names for rows that did not keep their own. */
export function toTrailEntry(row: AuditTrailEntity, people: KnownPeople): TrailEntry {
  const trail = trailOf(row.details);
  const words = actionWords(row.action);
  const current = row.actorId ? people.labels.get(row.actorId) : undefined;
  const byTheSystem = !row.actorId && (row.action.startsWith('system:') || row.action.startsWith('audit:'));
  // Nobody is signed in while signing up: the new person is the one who did it.
  const newPerson = row.action === 'users:signup' ? (trail.target ?? (row.resourceId ? people.labels.get(row.resourceId) : undefined) ?? asString(row.details?.email)) : null;
  const actorName = newPerson ? shortLabel(newPerson) : trail.actor ?? (row.actorId ? (current ? shortLabel(current) : 'A deleted account') : byTheSystem ? SPECIAL_ACTOR : 'Someone');
  const target = targetOf(row, trail, people, row.action);
  const changes = toChanges(row.action, trail.changes ?? legacyChanges(row.action, row.details));
  const selfService = row.action.startsWith('auth:') && words.type !== 'device' && row.resourceId === row.actorId;
  const shownTarget = selfService && !words.verb.includes('{t}') ? null : target;
  return {
    id: row.id,
    summary: buildSummary({ action: row.action, outcome: row.outcome, actorName, actorId: row.actorId, target, changes }),
    action: row.action,
    actionLabel: words.label,
    actor: { id: row.actorId, name: actorName },
    target: shownTarget,
    changes,
    at: row.createdAt.toISOString(),
    ip: row.ip,
    device: row.userAgent ? parseUserAgent(row.userAgent).label : null,
    outcome: row.outcome,
  };
}

/** What the filters offer: the kinds of thing and the actions, in plain words. */
export function filterOptions() {
  const inTrail = Object.entries(ACTION_WORDS).filter(([action]) => isTrailAction(action));
  const types = [...new Set(inTrail.map(([, a]) => a.type))].map((value) => ({ value, label: targetTypeLabel(value) }));
  const actions = inTrail.map(([value, a]) => ({ value, label: a.label, type: a.type }));
  return { types, actions };
}
